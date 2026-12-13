import { startTestDatabase, type TestDatabase } from "@hass/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.js";
import { allocateName } from "./naming.js";
import { withTenant } from "./tenant.js";

describe("M1-T03 naming series", () => {
  let db: TestDatabase;
  let tenantId = "";

  beforeAll(async () => {
    db = await startTestDatabase();
    await migrate(db.pool);
    const r = await db.pool.query<{ id: string }>(
      "INSERT INTO tenant (name) VALUES ('Tenant Naming') RETURNING id",
    );
    tenantId = r.rows[0]?.id ?? "";
  }, 180_000);

  afterAll(async () => {
    await db.stop();
  });

  it("T-NAME: 2 luồng song song × 50 → 100 tên duy nhất liên tục, không hổng", async () => {
    const allocateBatch = async (): Promise<string[]> => {
      const names: string[] = [];
      for (let i = 0; i < 50; i++) {
        const name = await withTenant(db.pool, tenantId, (client) =>
          allocateName(client, tenantId, "SINV-{YYYY}-{#####}", {
            date: new Date("2026-12-13T00:00:00Z"),
          }),
        );
        names.push(name);
      }
      return names;
    };
    const [a, b] = await Promise.all([allocateBatch(), allocateBatch()]);
    const all = [...a, ...b].sort();
    expect(new Set(all).size).toBe(100);
    expect(all[0]).toBe("SINV-2026-00001");
    expect(all[99]).toBe("SINV-2026-00100");
    for (let i = 0; i < 100; i++) {
      expect(all[i]).toBe(`SINV-2026-${String(i + 1).padStart(5, "0")}`);
    }
  }, 120_000);

  it("rollback trả lại số: cấp số rồi rollback thì lần sau dùng lại số đó", async () => {
    await expect(
      withTenant(db.pool, tenantId, async (client) => {
        await allocateName(client, tenantId, "ACC-{#####}", { date: new Date() });
        throw new Error("rollback cố ý");
      }),
    ).rejects.toThrow("rollback cố ý");
    const name = await withTenant(db.pool, tenantId, (client) =>
      allocateName(client, tenantId, "ACC-{#####}", { date: new Date() }),
    );
    expect(name).toBe("ACC-00001");
  });

  it("token {COMPANY_ABBR} và reset theo năm qua series_key", async () => {
    const n2026 = await withTenant(db.pool, tenantId, (client) =>
      allocateName(client, tenantId, "{COMPANY_ABBR}-{YY}{MM}-{###}", {
        date: new Date("2026-12-13T00:00:00Z"),
        companyAbbr: "HASS",
      }),
    );
    const n2027 = await withTenant(db.pool, tenantId, (client) =>
      allocateName(client, tenantId, "{COMPANY_ABBR}-{YY}{MM}-{###}", {
        date: new Date("2027-01-05T00:00:00Z"),
        companyAbbr: "HASS",
      }),
    );
    expect(n2026).toBe("HASS-2612-001");
    expect(n2027).toBe("HASS-2701-001");
  });
});
