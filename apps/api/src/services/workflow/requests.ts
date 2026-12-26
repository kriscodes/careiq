import { randomBytes, randomUUID } from 'node:crypto';
import type { TenantContext } from '../../middleware/tenant-context.js';
import { WorkflowError, body, id, instant, text } from '../../workflow/policy.js';
import { sha256 } from '../../workflow/storage.js';
import { type QueryClient, row } from '../../workflow/transaction.js';
import {
  commandResult,
  currentIsoTime,
  insert,
  patientDisplayName,
  tenantScope,
  update,
  validatedEmail,
} from './records.js';

export async function revokeAccess(client: QueryClient, requestId: string) {
  await client.query(
    'UPDATE patient_access_grants SET revoked_at=now(),revision=revision+1 WHERE request_id=$1 AND revoked_at IS NULL',
    [requestId],
  );
  await client.query(
    'UPDATE patient_sessions SET revoked_at=now(),revision=revision+1 WHERE request_id=$1 AND revoked_at IS NULL',
    [requestId],
  );
}

export async function closeRequest(
  client: QueryClient,
  tenant: TenantContext,
  request: any,
  state: string,
) {
  await revokeAccess(client, request.id);
  await client.query(
    "UPDATE document_request_items SET state='cancelled',is_open=false,revision=revision+1 WHERE request_id=$1 AND is_open",
    [request.id],
  );
  await client.query(
    "UPDATE signature_packets SET state=$2,revision=revision+1 WHERE request_id=$1 AND state IN ('pending','completing','failed')",
    [request.id, state],
  );
  await client.query(
    "UPDATE work_items SET state='cancelled',completed_at=now(),completion_reason_code=$2,revision=revision+1 WHERE request_id=$1 AND state IN ('open','in_progress')",
    [request.id, state],
  );
  await update(client, 'document_requests', tenant, request.id, { state });
}

export async function issueGrant(client: QueryClient, tenant: TenantContext, request: any) {
  const token = randomBytes(32).toString('base64url');
  await insert(client, 'patient_access_grants', tenant, {
    patient_id: request.patient_id,
    request_id: request.id,
    token_hash: sha256(Buffer.from(token)),
    expires_at: request.expires_at,
  });
  return '/patient-workflow#token=' + token;
}

export async function localDelivery(
  client: QueryClient,
  tenant: TenantContext,
  request: any,
  purpose: string,
) {
  if (request.recipient_email || request.recipient_phone) {
    const { enqueueLegacyRequestDelivery } = await import('../patient-delivery.service.js');
    const intent = await enqueueLegacyRequestDelivery(client, tenant, request, purpose);
    return { ...intent, intent_id: intent.id };
  }
  const sequence = Number(
    (
      await client.query(
        'SELECT coalesce(max(sequence),0)+1 AS next FROM delivery_attempts WHERE request_id=$1',
        [request.id],
      )
    ).rows[0].next,
  );
  const delivery = await insert(client, 'delivery_attempts', tenant, {
    patient_id: request.patient_id,
    request_id: request.id,
    purpose,
    sequence,
    channel: request.recipient_email ? 'email' : request.recipient_phone ? 'sms' : 'local_review',
    destination_snapshot: request.recipient_email ?? request.recipient_phone ?? 'local review',
    provider_id: 'unconfigured',
    state: 'failed',
    failure_code: 'DELIVERY_PROVIDER_UNAVAILABLE',
    completed_at: currentIsoTime(),
    dedupe_key: randomUUID(),
  });
  await insert(client, 'outbox_events', tenant, {
    event_type: 'delivery.unavailable',
    aggregate_id: request.id,
    aggregate_revision: Number(request.revision),
    payload: JSON.stringify({
      requestId: request.id,
      attemptId: delivery.id,
      channel: delivery.channel,
    }),
    last_failure_code: 'DELIVERY_PROVIDER_UNAVAILABLE',
  });
  await client.query(
    "INSERT INTO work_items(practice_id,location_id,patient_id,appointment_id,request_id,kind,assignee_user_id,due_at) VALUES($1,$2,$3,$4,$5,'delivery_follow_up',$6,$7) ON CONFLICT(practice_id,location_id,request_id,kind) WHERE kind='delivery_follow_up' AND state IN ('open','in_progress') DO NOTHING",
    [
      ...tenantScope(tenant),
      request.patient_id,
      request.appointment_id,
      request.id,
      request.assignee_user_id,
      request.due_at,
    ],
  );
  return delivery;
}

export function deliveryReceipt(delivery: {
  id: string;
  intent_id?: string;
  state?: string;
  failure_code?: string | null;
}) {
  return {
    deliveryState: delivery.state ?? 'failed',
    ...(delivery.intent_id ? { deliveryIntentId: delivery.intent_id } : { attemptId: delivery.id }),
    ...(delivery.failure_code ? { failureCode: delivery.failure_code } : {}),
  };
}

const consentText =
  'I consent to use electronic records and signatures for this document. I have reviewed the document and agree that my submitted signature records my intent to sign. I can decline before completion.';

export async function createRequest(
  client: QueryClient,
  tenant: TenantContext,
  target: string,
  p: Record<string, unknown>,
) {
  const patientId = id(p.patientId ?? target, 'patientId');
  const patient = await row(client, 'patients', tenant, patientId);
  if (patient.archived_at) {
    throw new WorkflowError('PATIENT_ARCHIVED', 409);
  }
  const appointmentId = p.appointmentId ? id(p.appointmentId) : null;
  if (appointmentId) {
    const a = await row(client, 'appointments', tenant, appointmentId);
    if (a.patient_id !== patientId || ['cancelled', 'completed', 'no_show'].includes(a.status)) {
      throw new WorkflowError('APPOINTMENT_UNAVAILABLE', 409);
    }
  }
  const purpose = String(p.purpose ?? 'collection');
  if (
    !['collection', 'signature', 'replacement'].includes(purpose) ||
    !Array.isArray(p.items) ||
    !p.items.length ||
    p.items.length > 30 ||
    (purpose === 'signature' && p.items.length !== 1)
  ) {
    throw new WorkflowError('INVALID_REQUEST_ITEMS', 422);
  }
  const recipient = body(
    p.recipient ?? { name: patientDisplayName(patient), channel: 'local_review' },
    ['name', 'channel', 'address'],
  );
  if (!['email', 'sms', 'local_review'].includes(String(recipient.channel))) {
    throw new WorkflowError('INVALID_CHANNEL', 422);
  }
  const dueAt = p.dueAt ? instant(p.dueAt, 'dueAt') : null,
    expiresAt = p.expiresAt
      ? instant(p.expiresAt, 'expiresAt')
      : new Date(Date.now() + 7 * 86400000);
  if (expiresAt <= new Date() || (dueAt && dueAt > expiresAt)) {
    throw new WorkflowError('INVALID_REQUEST_EXPIRY', 422);
  }
  const assignee = text(p.assigneeUserId, 'assigneeUserId', 128, true);
  if (assignee) {
    const active = await client.query(
      "SELECT a.user_id FROM location_assignments a JOIN practice_member_access m ON m.practice_id=a.practice_id AND m.user_id=a.user_id WHERE a.practice_id=$1 AND a.location_id=$2 AND a.user_id=$3 AND a.active AND m.status='active'",
      [...tenantScope(tenant), assignee],
    );
    if (!active.rowCount) {
      throw new WorkflowError('INVALID_ASSIGNEE', 422);
    }
  }
  const request = await insert(client, 'document_requests', tenant, {
    patient_id: patientId,
    appointment_id: appointmentId,
    purpose,
    recipient_name: text(recipient.name, 'recipient.name', 200),
    recipient_email: recipient.channel === 'email' ? validatedEmail(recipient.address) : null,
    recipient_phone:
      recipient.channel === 'sms' ? text(recipient.address, 'recipient.address', 40) : null,
    due_at: dueAt,
    expires_at: expiresAt,
    state: 'open',
    assignee_user_id: assignee,
    reason_code: text(p.reasonCode, 'reasonCode', 80, purpose !== 'replacement'),
    created_by_actor_id: tenant.userId,
  });
  let sourceVersion: any;
  for (const raw of p.items) {
    const item = body(raw, ['requirementId', 'sourceDocumentVersionId']);
    const r = await row(client, 'visit_requirements', tenant, id(item.requirementId));
    if (
      r.patient_id !== patientId ||
      (appointmentId && r.appointment_id !== appointmentId) ||
      r.lifecycle_state !== 'active'
    ) {
      throw new WorkflowError('REQUIREMENT_SCOPE_MISMATCH', 422);
    }
    if (purpose === 'signature') {
      sourceVersion = await row(
        client,
        'document_versions',
        tenant,
        id(item.sourceDocumentVersionId),
      );
      if (sourceVersion.template_version_id) {
        const sourceTemplate = await row(
          client,
          'template_versions',
          tenant,
          sourceVersion.template_version_id,
          false,
          true,
        );
        if (Number(sourceTemplate.schema_version) === 2) {
          throw new WorkflowError('FORM_COMPLETION_REQUEST_REQUIRED', 409);
        }
      }
      const d = await row(client, 'documents', tenant, sourceVersion.document_id);
      const f = await row(client, 'file_objects', tenant, sourceVersion.file_object_id);
      if (
        sourceVersion.patient_id !== patientId ||
        d.document_type_id !== r.document_type_id ||
        d.archived_at ||
        d.current_version_id !== sourceVersion.id ||
        f.status !== 'available' ||
        f.detected_media_type !== 'application/pdf'
      ) {
        throw new WorkflowError('SIGNATURE_SOURCE_UNAVAILABLE', 409);
      }
    }
    await insert(client, 'document_request_items', tenant, {
      patient_id: patientId,
      request_id: request.id,
      requirement_id: r.id,
      document_type_id: r.document_type_id,
      source_version_id: sourceVersion?.id ?? null,
    });
  }
  if (purpose === 'signature') {
    const packet = await insert(client, 'signature_packets', tenant, {
      patient_id: patientId,
      request_id: request.id,
      source_version_id: sourceVersion.id,
      recipient_snapshot: JSON.stringify({ name: request.recipient_name }),
      consent_text_version: 'careiq-electronic-consent-v1',
      consent_text: consentText,
      consent_hash: sha256(Buffer.from(consentText)),
    });
    await insert(client, 'signature_fields', tenant, {
      patient_id: patientId,
      packet_id: packet.id,
      field_key: 'patient_signature',
      page: 1,
      x: 0.1,
      y: 0.75,
      width: 0.5,
      height: 0.1,
      field_type: 'signature',
      required: true,
    });
  }
  const link = await issueGrant(client, tenant, request);
  const deliveryInput = p.delivery === undefined ? {} : body(p.delivery, ['sendNow']);
  if (deliveryInput.sendNow !== undefined && typeof deliveryInput.sendNow !== 'boolean') {
    throw new WorkflowError('INVALID_DELIVERY_OPTION', 422);
  }
  const sendNow = deliveryInput.sendNow === true;
  const delivery = sendNow ? await localDelivery(client, tenant, request, 'initial') : null;
  return commandResult(request.id, 'open', {
    revision: 1,
    localReviewPath: link,
    ...(delivery ? deliveryReceipt(delivery) : { deliveryState: 'not_requested' }),
  });
}
