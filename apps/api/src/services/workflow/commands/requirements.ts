import { WorkflowError, body, checkRevision, id, text } from '../../../workflow/policy.js';
import { row } from '../../../workflow/transaction.js';
import { recordWorkflowAudit } from '../../workflow-audit.js';
import { commandResult, currentIsoTime, update } from '../records.js';
import { linkEvidence, reconcile, workForRequirement } from '../requirements.js';
import type { CommandHandlers, WorkflowCommand } from './types.js';

async function reconcileRequirements({ client, tenant, target, input, context }: WorkflowCommand) {
  const p = body(input, ['apply']);
  const a = await row(client, 'appointments', tenant, id(target));
  checkRevision(a, context.expectedRevision);
  if (p.apply !== true) {
    throw new WorkflowError('EXPLICIT_APPLY_REQUIRED', 422);
  }
  const count = await reconcile(client, tenant, a, true);
  await update(client, 'appointments', tenant, a.id, {});
  return commandResult(a.id, undefined, { requirementCount: count });
}

async function changeWaiver({ client, tenant, action, target, input, context }: WorkflowCommand) {
  const p = body(input, ['reasonCode']);
  const r = await row(client, 'visit_requirements', tenant, id(target));
  checkRevision(r, context.expectedRevision);
  if (r.lifecycle_state === 'retired') {
    throw new WorkflowError('REQUIREMENT_RETIRED', 409);
  }
  const reason = text(p.reasonCode, 'reasonCode', 80)!;
  const waived = action.endsWith('.waiver');
  if ((waived && r.lifecycle_state === 'waived') || (!waived && r.lifecycle_state !== 'waived')) {
    throw new WorkflowError('INVALID_REQUIREMENT_TRANSITION', 409);
  }
  await recordWorkflowAudit(client, tenant, {
    action: waived ? 'requirements.waiver.granted' : 'requirements.waiver.revoked',
    entityType: 'requirement',
    entityId: r.id,
    reasonCode: reason,
    resources: [
      { resourceType: 'patient', resourceId: r.patient_id, patientId: r.patient_id },
      { resourceType: 'appointment', resourceId: r.appointment_id, patientId: r.patient_id },
    ],
    changes: [
      {
        resourceType: 'requirement',
        resourceId: r.id,
        fieldPath: 'waiver',
        captureMode: 'value',
        before: {
          reasonCode: r.waiver_reason_code,
          actor: r.waived_by_actor_id,
          at: r.waived_at,
        },
        after: waived ? { reasonCode: reason, actor: tenant.userId } : null,
      },
    ],
  });
  await update(
    client,
    'visit_requirements',
    tenant,
    r.id,
    waived
      ? {
          lifecycle_state: 'waived',
          waiver_reason_code: reason,
          waived_by_actor_id: tenant.userId,
          waived_at: currentIsoTime(),
        }
      : {
          lifecycle_state: 'active',
          waiver_reason_code: null,
          waived_by_actor_id: null,
          waived_at: null,
        },
  );
  if (waived) {
    await client.query(
      "UPDATE work_items SET state='completed',completion_reason_code='waived',completed_at=now(),revision=revision+1 WHERE requirement_id=$1 AND state IN ('open','in_progress')",
      [r.id],
    );
  } else {
    await workForRequirement(client, tenant, r);
  }
  return commandResult(r.id, waived ? 'waived' : 'active');
}

async function selectEvidence({ client, tenant, target, input, context }: WorkflowCommand) {
  const p = body(input, ['documentVersionId']);
  const r = await row(client, 'visit_requirements', tenant, id(target));
  checkRevision(r, context.expectedRevision);
  await linkEvidence(client, tenant, r, id(p.documentVersionId));
  return commandResult(r.id, 'satisfied');
}

export const requirementCommands: CommandHandlers = {
  'requirements.reconciliation': reconcileRequirements,
  'requirements.waiver': changeWaiver,
  'requirements.waiver-revocation': changeWaiver,
  'requirements.evidence': selectEvidence,
};
