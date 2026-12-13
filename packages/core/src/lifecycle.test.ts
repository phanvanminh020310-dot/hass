import { describe, expect, it } from "vitest";
import {
  canTransition,
  nextDocStatus,
  type DocAction,
  type DocStatus,
} from "./lifecycle.js";

const actions: DocAction[] = ["save", "submit", "cancel", "amend", "delete"];
const statuses: DocStatus[] = [0, 1, 2];

// Ma trận kỳ vọng §4.2 cho DocType submittable: [action][docstatus]
const expectedSubmittable: Record<DocAction, [boolean, boolean, boolean]> = {
  save: [true, false, false],
  submit: [true, false, false],
  cancel: [false, true, false],
  amend: [false, false, true],
  delete: [true, false, false],
};

describe("M1-T02 bảng chuyển docstatus", () => {
  it("từng ô ma trận action × docstatus (submittable)", () => {
    for (const action of actions) {
      for (const status of statuses) {
        expect(
          canTransition(action, status, { isSubmittable: true }),
          `${action} từ docstatus=${status}`,
        ).toBe(expectedSubmittable[action][status]);
      }
    }
  });

  it("DocType không submittable: không submit/cancel/amend, save/delete ở 0", () => {
    expect(canTransition("submit", 0, { isSubmittable: false })).toBe(false);
    expect(canTransition("cancel", 1, { isSubmittable: false })).toBe(false);
    expect(canTransition("amend", 2, { isSubmittable: false })).toBe(false);
    expect(canTransition("save", 0, { isSubmittable: false })).toBe(true);
    expect(canTransition("delete", 0, { isSubmittable: false })).toBe(true);
  });

  it("nextDocStatus đúng vòng đời", () => {
    expect(nextDocStatus("save", 0)).toBe(0);
    expect(nextDocStatus("submit", 0)).toBe(1);
    expect(nextDocStatus("cancel", 1)).toBe(2);
    expect(nextDocStatus("amend", 2)).toBe(0);
    expect(nextDocStatus("delete", 0)).toBeNull();
  });
});
