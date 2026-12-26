import {
  WorkflowError,
  assertTransition,
  body,
  checkRevision,
  id,
  instant,
  text,
} from '../../../workflow/policy.js';
import { row } from '../../../workflow/transaction.js';
import { recordWorkflowAudit } from '../../workflow-audit.js';
import { commandResult, currentIsoTime, insert, update } from '../records.js';
import { closeRequest } from '../requests.js';
import { reconcile } from '../requirements.js';
import { verifyAvailability } from '../scheduling.js';
import type { CommandHandlers, WorkflowCommand } from './types.js';

async function saveAppointment({
  client,
  tenant,
  action,
  target,
  input,
  context,
}: WorkflowCommand) {
  const p = body(input, [
    'patientId',
    'providerId',
    'scheduledAt',
    'endsAt',
    'visitTypeId',
    'reason',
  ]);
  const existing = action.endsWith('update')
    ? await row(client, 'appointments', tenant, id(target))
    : null;
  if (existing) {
    checkRevision(existing, context.expectedRevision);
    if (['completed', 'cancelled', 'no_show'].includes(existing.status)) {
      throw new WorkflowError('APPOINTMENT_TERMINAL', 409);
    }
    if (p.patientId !== undefined && p.patientId !== existing.patient_id) {
      throw new WorkflowError('PATIENT_IMMUTABLE', 422);
    }
  }
  const patientId = existing?.patient_id ?? id(p.patientId, 'patientId');
  const patient = await row(client, 'patients', tenant, patientId, false);
  if (patient.archived_at) {
    throw new WorkflowError('PATIENT_ARCHIVED', 409);
  }
  const providerId = id(p.providerId ?? existing?.provider_id, 'providerId'),
    start = instant(p.scheduledAt ?? existing?.scheduled_at?.toISOString(), 'scheduledAt'),
    end = instant(p.endsAt ?? existing?.ends_at?.toISOString(), 'endsAt');
  if (end <= start || end.getTime() - start.getTime() > 86400000) {
    throw new WorkflowError('INVALID_APPOINTMENT_INTERVAL', 422);
  }
  await verifyAvailability(client, tenant, providerId, start, end, existing?.id);
  const visitTypeId =
    p.visitTypeId === null
      ? null
      : p.visitTypeId !== undefined
        ? id(p.visitTypeId)
        : (existing?.visit_type_id ?? null);
  if (visitTypeId) {
    const visit = await row(client, 'visit_types', tenant, visitTypeId, false, true);
    if (!visit.active) {
      throw new WorkflowError('VISIT_TYPE_INACTIVE', 409);
    }
  }
  const values = {
    provider_id: providerId,
    scheduled_at: start,
    ends_at: end,
    visit_type_id: visitTypeId,
    reason:
      p.reason !== undefined ? text(p.reason, 'reason', 1000, true) : (existing?.reason ?? null),
  };
  const appointment = existing
    ? await update(client, 'appointments', tenant, existing.id, values)
    : await insert(client, 'appointments', tenant, { patient_id: patientId, ...values });
  if (!existing || existing.visit_type_id !== visitTypeId) {
    await reconcile(client, tenant, appointment, Boolean(existing));
  }
  if (existing && existing.visit_type_id === visitTypeId) {
    await client.query(
      "UPDATE visit_requirements vr SET due_at=$2::timestamptz+((extract(epoch FROM vr.due_at-$3::timestamptz))||' seconds')::interval,revision=revision+1 WHERE appointment_id=$1 AND lifecycle_state<>'retired'",
      [existing.id, start, existing.scheduled_at],
    );
  }
  if (existing) {
    await client.query(
      "UPDATE work_items w SET due_at=r.due_at,revision=w.revision+1,updated_at=now() FROM visit_requirements r WHERE w.requirement_id=r.id AND r.appointment_id=$1 AND w.state IN ('open','in_progress')",
      [existing.id],
    );
  }
  await recordWorkflowAudit(client, tenant, {
    action: action + '.details',
    entityType: 'appointment',
    entityId: appointment.id,
    requestId: context.requestId,
    resources: [
      { resourceType: 'patient', resourceId: patientId, patientId },
      { resourceType: 'appointment', resourceId: appointment.id, patientId },
    ],
    changes: existing
      ? [
          {
            resourceType: 'appointment',
            resourceId: appointment.id,
            fieldPath: 'scheduledAt',
            captureMode: 'value',
            before: existing.scheduled_at,
            after: start,
          },
        ]
      : [],
  });
  return commandResult(appointment.id, appointment.status, {
    revision: Number(appointment.revision),
  });
}

async function changeAppointmentStatus({
  client,
  tenant,
  action,
  target,
  input,
  context,
}: WorkflowCommand) {
  const p = body(input, ['status', 'reasonCode', 'note']);
  const a = await row(client, 'appointments', tenant, id(target));
  checkRevision(a, context.expectedRevision);
  const next = action.endsWith('cancellation') ? 'cancelled' : p.status;
  assertTransition(a.status, next);
  const values: Record<string, unknown> = { status: next };
  if (next === 'cancelled') {
    values.cancelled_at = currentIsoTime();
    values.cancelled_by_actor_id = tenant.userId;
    values.cancellation_reason_code = text(p.reasonCode, 'reasonCode', 80);
    values.cancellation_note = text(p.note, 'note', 1000, true);
  }
  await update(client, 'appointments', tenant, a.id, values);
  if (['cancelled', 'no_show'].includes(String(next))) {
    await client.query(
      "UPDATE work_items SET state='cancelled',completed_at=now(),completion_reason_code='appointment_closed',revision=revision+1 WHERE appointment_id=$1 AND state IN ('open','in_progress')",
      [a.id],
    );
    const openRequests = (
      await client.query(
        "SELECT * FROM document_requests WHERE appointment_id=$1 AND state='open' FOR UPDATE",
        [a.id],
      )
    ).rows;
    for (const request of openRequests) {
      await closeRequest(client, tenant, request, 'cancelled');
    }
  }
  return commandResult(a.id, String(next), {
    revision: Number(a.revision) + 1,
    notification: { status: 'not_requested' },
  });
}

export const appointmentCommands: CommandHandlers = {
  'appointments.create': saveAppointment,
  'appointments.update': saveAppointment,
  'appointments.status': changeAppointmentStatus,
  'appointments.cancellation': changeAppointmentStatus,
};
