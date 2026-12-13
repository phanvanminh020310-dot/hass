export interface ApiEnvelope<T> {
  ok: boolean;
  data: T;
  meta: Record<string, unknown>;
  error?: { code: string; message: string; fields?: Record<string, string> };
}
let apiUrlCache: string | null = null;
async function apiUrl(): Promise<string> {
  if (!apiUrlCache) {
    const res = await fetch("/api/config");
    apiUrlCache = ((await res.json()) as { apiUrl: string }).apiUrl;
  }
  return apiUrlCache;
}
export function getToken(): string | null {
  return typeof window === "undefined" ? null : localStorage.getItem("hass:token");
}
export function setToken(token: string | null): void {
  if (token) localStorage.setItem("hass:token", token);
  else localStorage.removeItem("hass:token");
}
export class ApiClientError extends Error {
  code: string;
  fields: Record<string, string>;
  constructor(code: string, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.code = code;
    this.fields = fields;
  }
}
export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<ApiEnvelope<T>> {
  const base = await apiUrl();
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new ApiClientError("INTERNAL", "Không kết nối được tới máy chủ API");
  }
  const body = (await res.json()) as ApiEnvelope<T>;
  if (!body.ok) {
    throw new ApiClientError(body.error?.code ?? "INTERNAL", body.error?.message ?? "Lỗi hệ thống", body.error?.fields);
  }
  return body;
}
