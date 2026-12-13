import {
  assertCanTransition, inboxRolesForState, KernelError, type WorkflowDef,
} from "@hass/core";
import type { PoolClient } from "pg";
import { writeAudit } from "./audit.js";
import { getDocument } from "./lifecycle.js";
import { emitOutbox } from "./outbox.js";

/** Áp dụng chuyển trạng thái workflow, sinh task inbox cho role bước tiếp. */
export async function applyWorkflowTransition(
  client: PoolClient,
  tenantId: string,
  workflow: WorkflowDef,
  documentId: string,
  action: string,
  actor: { id: string; roles: string[] },
): Promise<string> {
  const doc = await getDocument(client, tenantId, documentId);
  if (doc.doctype !== workflow.doctype) {
    throw new KernelError("VALIDATION", "Workflow không áp dụng cho DocType này");
  }
  const stateRow = await client.query<{ workflow_state: string | null }>(
    "SELECT workflow_state FROM document WHERE tenant_id = $1 AND id = $2",
    [tenantId, documentId],
  );
  const fromState = stateRow.rows[0]?.workflow_state ?? workflow.initialState;
  const transition = assertCanTransition(workflow, fromState, action, actor, doc.ownerId);

  await client.query(
    `UPDATE document SET workflow_state = $1, version = version + 1, updated_at = now()
     WHERE tenant_id = $2 AND id = $3`,
    [transition.to, tenantId, documentId],
  );
  await client.query(
    `UPDATE workflow_task SET status = 'done', completed_at = now()
     WHERE tenant_id = $1 AND document_id = $2 AND status = 'open'`,
    [tenantId, documentId],
  );
  for (const role of inboxRolesForState(workflow, transition.to)) {
    await client.query(
      `INSERT INTO workflow_task (tenant_id, doctype, document_id, document_name, state, assigned_role)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenantId, doc.doctype, documentId, doc.name, transition.to, role],
    );
  }
  await writeAudit(client, {
    tenantId, doctype: doc.doctype, documentId, documentName: doc.name,
    action: `workflow:${action}`, actorId: actor.id,
    diff: { workflow_state: { from: fromState, to: transition.to } },
  });
  await emitOutbox(client, tenantId, "workflow.transitioned", {
    doctype: doc.doctype, id: documentId, name: doc.name,
    from: fromState, to: transition.to, action,
  });
  return transition.to;
}

export interface InboxTask {
  id: string;
  doctype: string;
  documentId: string;
  documentName: string;
  state: string;
  assignedRole: string;
}

export async function listInbox(
  client: PoolClient, tenantId: string, roles: string[],
): Promise<InboxTask[]> {
  const r = await client.query<{
    id: string; doctype: string; document_id: string;
    document_name: string; state: string; assigned_role: string;
  }>(
    `SELECT id, doctype, document_id, document_name, state, assigned_role
     FROM workflow_task
     WHERE tenant_id = $1 AND status = 'open' AND assigned_role = ANY($2::text[])
     ORDER BY created_at`,
    [tenantId, roles],
  );
  return r.rows.map((row) => ({
    id: row.id, doctype: row.doctype, documentId: row.document_id,
    documentName: row.document_name, state: row.state, assignedRole: row.assigned_role,
  }));
}
