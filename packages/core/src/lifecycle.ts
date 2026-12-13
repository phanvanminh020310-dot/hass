/** Vòng đời chứng từ §4.2: docstatus 0=Nháp, 1=Đã ghi sổ, 2=Đã hủy. */
export type DocStatus = 0 | 1 | 2;
export type DocAction = "save" | "submit" | "cancel" | "amend" | "delete";

/** Bảng tra duy nhất: action → các docstatus nguồn được phép. */
const TRANSITIONS: Record<DocAction, readonly DocStatus[]> = {
  save: [0],
  submit: [0],
  cancel: [1],
  amend: [2],
  delete: [0],
};

const NEXT: Record<DocAction, DocStatus | null> = {
  save: 0,
  submit: 1,
  cancel: 2,
  amend: 0,
  delete: null,
};

export function canTransition(
  action: DocAction,
  from: DocStatus,
  options: { isSubmittable: boolean },
): boolean {
  if (!options.isSubmittable && (action === "submit" || action === "cancel" || action === "amend")) {
    return false;
  }
  return TRANSITIONS[action].includes(from);
}

export function nextDocStatus(action: DocAction, from: DocStatus): DocStatus | null {
  void from; // trạng thái đích chỉ phụ thuộc action theo bảng §4.2
  return NEXT[action];
}
