import { KernelError } from "./errors.js";

/** Workflow khai báo (§4 kernel): state, transition, guard role, chặn tự duyệt. */
export interface WorkflowTransition {
  from: string;
  to: string;
  action: string;
  roles: string[];
  forbidSelfApproval?: boolean;
}

export interface WorkflowDef {
  name: string;
  doctype: string;
  initialState: string;
  states: string[];
  transitions: WorkflowTransition[];
}

export function findTransition(
  workflow: WorkflowDef, fromState: string, action: string,
): WorkflowTransition {
  const transition = workflow.transitions.find(
    (t) => t.from === fromState && t.action === action,
  );
  if (!transition) {
    throw new KernelError(
      "VALIDATION",
      `Không có chuyển trạng thái "${action}" từ "${fromState}" trong workflow ${workflow.name}`,
    );
  }
  return transition;
}

export function assertCanTransition(
  workflow: WorkflowDef,
  fromState: string,
  action: string,
  actor: { id: string; roles: string[] },
  documentOwnerId: string,
): WorkflowTransition {
  const transition = findTransition(workflow, fromState, action);
  if (!transition.roles.some((role) => actor.roles.includes(role))) {
    throw new KernelError(
      "FORBIDDEN",
      `Vai trò của bạn không được thực hiện "${action}" (cần: ${transition.roles.join(", ")})`,
    );
  }
  if (transition.forbidSelfApproval && actor.id === documentOwnerId) {
    throw new KernelError("FORBIDDEN", "Không được tự duyệt chứng từ của chính mình");
  }
  return transition;
}

/** Role nhận task inbox khi chứng từ vào một trạng thái (role của transition đi ra). */
export function inboxRolesForState(workflow: WorkflowDef, state: string): string[] {
  const roles = new Set<string>();
  for (const t of workflow.transitions) {
    if (t.from === state) for (const role of t.roles) roles.add(role);
  }
  return [...roles];
}
