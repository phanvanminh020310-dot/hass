import { canTransition, type DocStatus } from "./lifecycle.js";

/** Phân quyền 4 lớp §4.4 — hàm thuần, không import DB/meta (kiểu cấu trúc). */
export type PermissionAction =
  | "read" | "write" | "create" | "delete" | "submit" | "cancel" | "amend"
  | "report" | "export" | "print" | "share";

export interface PermissionField {
  fieldname: string;
  fieldtype: string;
  options?: string;
  permlevel?: number;
}

export interface RolePermission {
  role: string;
  permlevel: number;
  read: boolean; write: boolean; create: boolean; delete: boolean;
  submit: boolean; cancel: boolean; amend: boolean; report: boolean;
  export: boolean; print: boolean; share: boolean; ifOwner: boolean;
}

export interface PermissionDef {
  name: string;
  isSubmittable: boolean;
  fields: PermissionField[];
  permissions: RolePermission[];
}

export interface UserPermission {
  fieldname: string;
  allowedValues: string[];
  applyToEmpty?: boolean;
}

export interface PermissionUser {
  id: string;
  roles: string[];
  userPermissions: UserPermission[];
}

export interface PermissionDoc {
  docstatus: DocStatus;
  ownerId: string;
  data: Record<string, unknown>;
}

export interface PermissionResult {
  allowed: boolean;
  reason: string;
  visibleFields: string[];
  writableFields: string[];
}

const DOCSTATUS_ACTIONS: Partial<Record<PermissionAction, "save" | "submit" | "cancel" | "amend" | "delete">> = {
  write: "save",
  submit: "submit",
  cancel: "cancel",
  amend: "amend",
  delete: "delete",
};

export function evaluate(
  user: PermissionUser,
  def: PermissionDef,
  doc: PermissionDoc | null,
  action: PermissionAction,
): PermissionResult {
  const rolePerms = def.permissions.filter((p) => user.roles.includes(p.role));
  const basePerms = rolePerms.filter((p) => p.permlevel === 0);
  const deny = (reason: string): PermissionResult => ({
    allowed: false, reason, visibleFields: [], writableFields: [],
  });

  if (basePerms.length === 0) return deny("Không có vai trò được cấp quyền trên DocType này");
  const granted = basePerms.filter((p) => p[action]);
  if (granted.length === 0) return deny(`Vai trò không có quyền ${action}`);

  // ifOwner: chỉ khi mọi quyền cấp đều ifOwner mới giới hạn theo chủ sở hữu.
  if (doc && granted.every((p) => p.ifOwner) && doc.ownerId !== user.id) {
    return deny("Chỉ chủ sở hữu bản ghi mới được thao tác (ifOwner)");
  }

  // User Permission theo giá trị Link.
  if (doc) {
    for (const up of user.userPermissions) {
      const value = doc.data[up.fieldname];
      if (value === null || value === undefined || value === "") {
        if (up.applyToEmpty === false) {
          return deny(`Bản ghi trống ${up.fieldname} ngoài phạm vi được phép`);
        }
        continue;
      }
      if (!up.allowedValues.includes(String(value))) {
        return deny(`Giá trị ${up.fieldname} ngoài phạm vi được phép`);
      }
    }
  }

  // Docstatus chặn action vòng đời.
  const lifecycleAction = DOCSTATUS_ACTIONS[action];
  if (doc && lifecycleAction) {
    if (!canTransition(lifecycleAction, doc.docstatus, { isSubmittable: def.isSubmittable })) {
      return deny("Trạng thái chứng từ không cho phép thao tác này");
    }
  }

  const readableLevels = new Set(
    rolePerms.filter((p) => p.read).map((p) => p.permlevel),
  );
  const writableLevels = new Set(
    rolePerms.filter((p) => p.write).map((p) => p.permlevel),
  );
  const visibleFields = def.fields
    .filter((f) => readableLevels.has(f.permlevel ?? 0))
    .map((f) => f.fieldname);
  const writableFields = def.fields
    .filter((f) => writableLevels.has(f.permlevel ?? 0))
    .map((f) => f.fieldname);

  return { allowed: true, reason: "Được phép", visibleFields, writableFields };
}

/** Cờ quyền cho API trả theo bản ghi (§4.4). */
export function documentPermissions(
  user: PermissionUser, def: PermissionDef, doc: PermissionDoc,
): Record<string, boolean> {
  return {
    can_read: evaluate(user, def, doc, "read").allowed,
    can_write: evaluate(user, def, doc, "write").allowed,
    can_submit: evaluate(user, def, doc, "submit").allowed,
    can_cancel: evaluate(user, def, doc, "cancel").allowed,
    can_amend: evaluate(user, def, doc, "amend").allowed,
    can_delete: evaluate(user, def, doc, "delete").allowed,
  };
}
