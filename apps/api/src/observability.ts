import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";

/**
 * Quan sát/vận hành M10-T05 (ADR-013): tracer/metrics tối thiểu tương thích
 * OpenTelemetry (OTLP/HTTP JSON), không thư viện nặng ngoài §2.
 * Tắt mặc định: chỉ export span khi enabled; metrics luôn đếm trong tiến trình
 * (chi phí thấp), /metrics bảo vệ bằng token khi cấu hình.
 */
export interface SpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startUnixMs: number;
  durationMs: number;
  statusCode: number;
  attributes: Record<string, string>;
}

export interface ObservabilityOptions {
  enabled?: boolean;
  exporter?: "none" | "console" | "otlp" | "memory";
  otlpEndpoint?: string;
  serviceName?: string;
  metricsToken?: string;
  sink?: SpanRecord[];
}

export function observabilityFromEnv(): ObservabilityOptions {
  const enabled = process.env["OTEL_ENABLED"] === "1";
  const endpoint = process.env["OTEL_EXPORTER_OTLP_ENDPOINT"];
  return {
    enabled,
    exporter: !enabled ? "none" : endpoint ? "otlp" : "console",
    ...(endpoint ? { otlpEndpoint: endpoint } : {}),
    serviceName: process.env["OTEL_SERVICE_NAME"] ?? "hass-api",
    ...(process.env["METRICS_TOKEN"]
      ? { metricsToken: process.env["METRICS_TOKEN"] } : {}),
  };
}

const hex = (bytes: number) => randomBytes(bytes).toString("hex");

/** Parse W3C traceparent: 00-<traceId 32hex>-<spanId 16hex>-<flags>. */
export function parseTraceparent(
  header: string | undefined,
): { traceId: string; parentSpanId: string } | null {
  if (!header) return null;
  const m = /^[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(header.trim());
  return m ? { traceId: m[1] ?? "", parentSpanId: m[2] ?? "" } : null;
}

class Metrics {
  private counters = new Map<string, number>();
  private durations: { labels: string; ms: number }[] = [];
  private startedAt = Date.now();

  inc(name: string, labels: Record<string, string>): void {
    const key = `${name}{${Object.entries(labels)
      .map(([k, v]) => `${k}="${v.replace(/"/g, "")}"`).join(",")}}`;
    this.counters.set(key, (this.counters.get(key) ?? 0) + 1);
  }

  observeDuration(labels: Record<string, string>, ms: number): void {
    const key = Object.entries(labels)
      .map(([k, v]) => `${k}="${v.replace(/"/g, "")}"`).join(",");
    this.durations.push({ labels: key, ms });
    if (this.durations.length > 5000) this.durations.splice(0, 1000);
  }

  render(): string {
    const lines = [
      "# HELP hass_http_requests_total Tổng request HTTP theo method/route/status",
      "# TYPE hass_http_requests_total counter",
    ];
    for (const [key, value] of [...this.counters.entries()].sort()) {
      lines.push(`${key} ${value}`);
    }
    lines.push(
      "# HELP hass_http_request_duration_ms Thời lượng request (summary đơn giản)",
      "# TYPE hass_http_request_duration_ms summary");
    const byLabels = new Map<string, number[]>();
    for (const d of this.durations) {
      const arr = byLabels.get(d.labels) ?? [];
      arr.push(d.ms);
      byLabels.set(d.labels, arr);
    }
    for (const [labels, values] of [...byLabels.entries()].sort()) {
      const sorted = [...values].sort((a, b) => a - b);
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
      lines.push(`hass_http_request_duration_ms{${labels},quantile="0.95"} ${p95.toFixed(2)}`);
      lines.push(`hass_http_request_duration_ms_count{${labels}} ${values.length}`);
      lines.push(`hass_http_request_duration_ms_sum{${labels}} ${values.reduce((a, b) => a + b, 0).toFixed(2)}`);
    }
    lines.push("# TYPE hass_process_uptime_seconds gauge",
      `hass_process_uptime_seconds ${Math.floor((Date.now() - this.startedAt) / 1000)}`);
    return lines.join("\n") + "\n";
  }
}

function exportSpan(options: ObservabilityOptions, span: SpanRecord): void {
  if (!options.enabled) return;
  if (options.exporter === "memory") options.sink?.push(span);
  else if (options.exporter === "console") {
    console.log(JSON.stringify({ otel: "span", service: options.serviceName ?? "hass-api", ...span }));
  } else if (options.exporter === "otlp" && options.otlpEndpoint) {
    const url = options.otlpEndpoint.replace(/\/$/, "") + "/v1/traces";
    const body = {
      resourceSpans: [{
        resource: { attributes: [{ key: "service.name",
          value: { stringValue: options.serviceName ?? "hass-api" } }] },
        scopeSpans: [{ scope: { name: "hass-api" }, spans: [{
          traceId: span.traceId, spanId: span.spanId,
          ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
          name: span.name, kind: 2,
          startTimeUnixNano: String(span.startUnixMs * 1_000_000),
          endTimeUnixNano: String(Math.round((span.startUnixMs + span.durationMs) * 1_000_000)),
          attributes: Object.entries(span.attributes)
            .map(([key, value]) => ({ key, value: { stringValue: value } })),
          status: { code: span.statusCode >= 500 ? 2 : 1 },
        }] }],
      }],
    };
    // Export không chặn request; lỗi exporter không làm hỏng nghiệp vụ.
    void fetch(url, { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body) }).catch(() => undefined);
  }
}

export interface HealthData {
  status: "ok" | "degraded" | "down";
  db: "ok" | "not_configured" | "error";
  migrationVersion: string | null;
  migrationsApplied: number;
}

/** Healthcheck sâu: DB thật + phiên bản migration đã áp dụng. */
export async function deepHealth(pool?: Pool): Promise<{ httpStatus: number; data: HealthData }> {
  if (!pool) {
    return { httpStatus: 200, data: {
      status: "degraded", db: "not_configured", migrationVersion: null, migrationsApplied: 0 } };
  }
  try {
    await pool.query("SELECT 1");
    const r = await pool.query<{ name: string; n: string }>(
      `SELECT (SELECT name FROM _migrations ORDER BY name DESC LIMIT 1) AS name,
              (SELECT count(*) FROM _migrations) AS n`);
    const applied = Number(r.rows[0]?.n ?? "0");
    return { httpStatus: applied > 0 ? 200 : 503, data: {
      status: applied > 0 ? "ok" : "down", db: "ok",
      migrationVersion: r.rows[0]?.name ?? null, migrationsApplied: applied } };
  } catch {
    return { httpStatus: 503, data: {
      status: "down", db: "error", migrationVersion: null, migrationsApplied: 0 } };
  }
}

declare module "fastify" {
  interface FastifyRequest {
    traceId?: string;
    spanStartMs?: number;
    parentSpanId?: string;
  }
}

/** Gắn hook tracing/metrics + route /health sâu và /metrics. */
export function registerObservability(
  app: FastifyInstance, options: ObservabilityOptions, pool?: Pool,
): void {
  const metrics = new Metrics();
  app.addHook("onRequest", async (request, reply) => {
    const parent = parseTraceparent(
      typeof request.headers["traceparent"] === "string"
        ? request.headers["traceparent"] : undefined);
    request.traceId = parent?.traceId ?? hex(16);
    if (parent) request.parentSpanId = parent.parentSpanId;
    request.spanStartMs = Date.now();
    reply.header("x-trace-id", request.traceId);
  });
  app.addHook("onResponse", async (request, reply) => {
    const route = request.routeOptions?.url ?? "unknown";
    const durationMs = Date.now() - (request.spanStartMs ?? Date.now());
    const labels = { method: request.method, route, status: String(reply.statusCode) };
    metrics.inc("hass_http_requests_total", labels);
    metrics.observeDuration({ method: request.method, route }, durationMs);
    exportSpan(options, {
      traceId: request.traceId ?? hex(16), spanId: hex(8),
      ...(request.parentSpanId ? { parentSpanId: request.parentSpanId } : {}),
      name: `${request.method} ${route}`,
      startUnixMs: request.spanStartMs ?? Date.now(), durationMs,
      statusCode: reply.statusCode,
      attributes: { "http.method": request.method, "http.route": route,
        "http.status_code": String(reply.statusCode) },
    });
  });

  app.get("/health", async (_request, reply) => {
    const { httpStatus, data } = await deepHealth(pool);
    return reply.status(httpStatus).send({ ok: httpStatus === 200, data, meta: {} });
  });

  app.get("/metrics", async (request, reply) => {
    if (options.metricsToken
      && request.headers["x-metrics-token"] !== options.metricsToken) {
      return reply.status(401).send({ ok: false,
        error: { code: "UNAUTHORIZED", message: "Thiếu token metrics", fields: {} } });
    }
    return reply.header("content-type", "text/plain; version=0.0.4")
      .send(metrics.render());
  });
}
