import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evaluate, type PermissionDoc, type PermissionUser } from "./permission.js";

const def = {
  name: "Sales Invoice",
  isSubmittable: true,
  fields: [
    { fieldname: "company", fieldtype: "Link", options: "Company" },
    { fieldname: "warehouse", fieldtype: "Link", options: "Warehouse" },
    { fieldname: "margin", fieldtype: "Percent", permlevel: 1 },
  ],
  permissions: [
    {
      role: "Sales User", permlevel: 0, read: true, write: true, create: true,
      delete: false, submit: true, cancel: false, amend: false, report: true,
      export: false, print: true, share: false, ifOwner: true,
    },
    {
      role: "Sales Manager", permlevel: 0, read: true, write: true, create: true,
      delete: true, submit: true, cancel: true, amend: true, report: true,
      export: true, print: true, share: true, ifOwner: false,
    },
    {
      role: "Sales Manager", permlevel: 1, read: true, write: true, create: false,
      delete: false, submit: false, cancel: false, amend: false, report: false,
      export: false, print: false, share: false, ifOwner: false,
    },
  ],
};

const doc: PermissionDoc = {
  docstatus: 0, ownerId: "user-1",
  data: { company: "CT-A", warehouse: "KHO-1", margin: "10" },
};

describe("M1-T07 permission evaluate", () => {
  it("role + ifOwner: chủ sở hữu được, người khác bị chặn", () => {
    const owner: PermissionUser = { id: "user-1", roles: ["Sales User"], userPermissions: [] };
    const other: PermissionUser = { id: "user-2", roles: ["Sales User"], userPermissions: [] };
    expect(evaluate(owner, def, doc, "write").allowed).toBe(true);
    expect(evaluate(other, def, doc, "write").allowed).toBe(false);
    expect(evaluate(other, def, doc, "read").allowed).toBe(false);
  });

  it("user permission giới hạn theo Link; NULL vẫn thấy khi applyToEmpty", () => {
    const user: PermissionUser = {
      id: "mgr", roles: ["Sales Manager"],
      userPermissions: [{ fieldname: "company", allowedValues: ["CT-B"] }],
    };
    expect(evaluate(user, def, doc, "read").allowed).toBe(false);
    const nullDoc: PermissionDoc = { ...doc, data: { ...doc.data, company: null } };
    expect(evaluate(user, def, nullDoc, "read").allowed).toBe(true);
    const strict: PermissionUser = {
      ...user,
      userPermissions: [{ fieldname: "company", allowedValues: ["CT-B"], applyToEmpty: false }],
    };
    expect(evaluate(strict, def, nullDoc, "read").allowed).toBe(false);
  });

  it("docstatus chặn action không hợp lệ dù có quyền role", () => {
    const mgr: PermissionUser = { id: "mgr", roles: ["Sales Manager"], userPermissions: [] };
    expect(evaluate(mgr, def, { ...doc, docstatus: 1 }, "write").allowed).toBe(false);
    expect(evaluate(mgr, def, { ...doc, docstatus: 1 }, "cancel").allowed).toBe(true);
    expect(evaluate(mgr, def, { ...doc, docstatus: 2 }, "amend").allowed).toBe(true);
  });

  it("permlevel: field level 1 chỉ role có quyền level đó mới thấy", () => {
    const sales: PermissionUser = { id: "user-1", roles: ["Sales User"], userPermissions: [] };
    const mgr: PermissionUser = { id: "mgr", roles: ["Sales Manager"], userPermissions: [] };
    expect(evaluate(sales, def, doc, "read").visibleFields).not.toContain("margin");
    expect(evaluate(mgr, def, doc, "read").visibleFields).toContain("margin");
  });

  it("property ma trận ≥1000 mẫu: không có cờ quyền thì không bao giờ allowed", () => {
    const actions = ["read", "write", "create", "delete", "submit", "cancel", "amend"] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(...actions),
        fc.constantFrom<0 | 1 | 2>(0, 1, 2),
        fc.boolean(),
        fc.boolean(),
        (action, docstatus, isOwner, hasRole) => {
          const user: PermissionUser = {
            id: isOwner ? "user-1" : "user-x",
            roles: hasRole ? ["Sales User"] : ["Guest"],
            userPermissions: [],
          };
          const result = evaluate(user, def, { ...doc, docstatus }, action);
          if (!hasRole) return result.allowed === false;
          const perm = def.permissions[0] as unknown as Record<string, boolean>;
          if (!perm[action]) return result.allowed === false;
          return true;
        },
      ),
      { numRuns: 1500 },
    );
  });
});
