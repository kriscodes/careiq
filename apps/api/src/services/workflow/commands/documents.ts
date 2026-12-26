import { WorkflowError, body, checkRevision, id, text } from '../../../workflow/policy.js';
import { row } from '../../../workflow/transaction.js';
import { recordWorkflowAudit } from '../../workflow-audit.js';
import { commandResult, currentIsoTime, insert, update } from '../records.js';
import { linkEvidence, workForRequirement } from '../requirements.js';
import type { CommandHandlers, WorkflowCommand } from './types.js';

async function selectCurrentVersion({ client, tenant, target, input, context }: WorkflowCommand) {
  const p = body(input, ['documentVersionId', 'reasonCode']);
  const document = await row(client, 'documents', tenant, id(target));
  checkRevision(document, context.expectedRevision);
  if (document.archived_at) {
    throw new WorkflowError('DOCUMENT_ARCHIVED', 409);
  }
  const version = await row(client, 'document_versions', tenant, id(p.documentVersionId));
  if (version.document_id !== document.id || version.patient_id !== document.patient_id) {
    throw new WorkflowError('DOCUMENT_SCOPE_MISMATCH', 422);
  }
  const file = await row(client, 'file_objects', tenant, version.file_object_id);
  if (file.status !== 'available') {
    throw new WorkflowError('DOCUMENT_UNAVAILABLE', 409);
  }
  text(p.reasonCode, 'reasonCode', 80);
  await update(client, 'documents', tenant, document.id, { current_version_id: version.id });
  return commandResult(document.id, 'available', { documentVersionId: version.id });
}

async function changeArchiveState({
  client,
  tenant,
  action,
  target,
  input,
  context,
}: WorkflowCommand) {
  const p = body(input, ['reasonCode']);
  const d = await row(client, 'documents', tenant, id(target));
  checkRevision(d, context.expectedRevision);
  const archived = action.endsWith('archive');
  if (archived === Boolean(d.archived_at)) {
    throw new WorkflowError('INVALID_DOCUMENT_TRANSITION', 409);
  }
  await update(
    client,
    'documents',
    tenant,
    d.id,
    archived
      ? {
          archived_at: currentIsoTime(),
          archived_by_actor_id: tenant.userId,
          archive_reason_code: text(p.reasonCode, 'reasonCode', 80),
        }
      : { archived_at: null, archived_by_actor_id: null, archive_reason_code: null },
  );
  if (archived) {
    const links = (
      await client.query(
        'SELECT r.* FROM visit_requirements r JOIN requirement_evidence e ON e.requirement_id=r.id JOIN document_versions v ON v.id=e.document_version_id WHERE v.document_id=$1 AND e.revoked_at IS NULL',
        [d.id],
      )
    ).rows;
    await client.query(
      "UPDATE requirement_evidence SET revoked_at=now(),revocation_reason_code='document_archived',revision=revision+1 WHERE document_version_id IN (SELECT id FROM document_versions WHERE document_id=$1) AND revoked_at IS NULL",
      [d.id],
    );
    for (const r of links) {
      await workForRequirement(client, tenant, r);
    }
  }
  return commandResult(d.id, archived ? 'archived' : 'active');
}

async function reviewDocument({ client, tenant, target, input, context }: WorkflowCommand) {
  const p = body(input, [
    'decision',
    'requirementIds',
    'expectedDocumentRevision',
    'reasonCode',
    'note',
    'supersedesReviewId',
  ]);
  const v = await row(client, 'document_versions', tenant, id(target));
  const d = await row(client, 'documents', tenant, v.document_id);
  checkRevision(d, Number(p.expectedDocumentRevision));
  if (d.archived_at || d.current_version_id !== v.id) {
    throw new WorkflowError('DOCUMENT_VERSION_NOT_CURRENT', 409);
  }
  const f = await row(client, 'file_objects', tenant, v.file_object_id);
  if (f.status !== 'available') {
    throw new WorkflowError('DOCUMENT_UNAVAILABLE', 409);
  }
  if (!['accepted', 'replacement_required'].includes(String(p.decision))) {
    throw new WorkflowError('INVALID_REVIEW_DECISION', 422);
  }
  const head = (
    await client.query(
      'SELECT r.* FROM document_reviews r WHERE document_version_id=$1 AND NOT EXISTS(SELECT 1 FROM document_reviews successor WHERE successor.supersedes_review_id=r.id) FOR UPDATE',
      [v.id],
    )
  ).rows[0];
  if ((head && p.supersedesReviewId !== head.id) || (!head && p.supersedesReviewId)) {
    throw new WorkflowError('REVIEW_HEAD_CONFLICT', 409);
  }
  const auditId = await recordWorkflowAudit(client, tenant, {
    action: head ? 'documents.review.corrected' : 'documents.review.decided',
    entityType: 'document_version',
    entityId: v.id,
    requestId: context.requestId,
    resources: [
      { resourceType: 'patient', resourceId: v.patient_id, patientId: v.patient_id },
      { resourceType: 'document', resourceId: d.id, patientId: v.patient_id },
      { resourceType: 'document_version', resourceId: v.id, patientId: v.patient_id },
    ],
    metadata: { fromState: head?.decision ?? null, toState: p.decision, sourceHash: f.sha256 },
  });
  const review = await insert(client, 'document_reviews', tenant, {
    patient_id: v.patient_id,
    document_version_id: v.id,
    reviewer_actor_id: tenant.userId,
    decision: p.decision,
    reason_code: text(p.reasonCode, 'reasonCode', 80, p.decision === 'accepted'),
    note: text(p.note, 'note', 1000, true),
    supersedes_review_id: head?.id ?? null,
    audit_event_id: auditId,
  });
  const affected = (
    await client.query(
      'SELECT DISTINCT r.* FROM visit_requirements r JOIN requirement_evidence e ON e.requirement_id=r.id WHERE e.document_version_id=$1 AND e.revoked_at IS NULL',
      [v.id],
    )
  ).rows;
  if (head) {
    await client.query(
      "UPDATE requirement_evidence SET revoked_at=now(),revocation_reason_code='review_corrected',revision=revision+1 WHERE accepted_review_id=$1 AND revoked_at IS NULL",
      [head.id],
    );
  }
  if (p.decision === 'replacement_required') {
    await client.query(
      "UPDATE requirement_evidence SET revoked_at=now(),revocation_reason_code='replacement_required',revision=revision+1 WHERE document_version_id=$1 AND revoked_at IS NULL",
      [v.id],
    );
  }
  for (const r of affected) {
    await workForRequirement(
      client,
      tenant,
      r,
      p.decision === 'replacement_required' ? 'replace' : 'review',
    );
  }
  if (!Array.isArray(p.requirementIds) || p.requirementIds.length > 100) {
    throw new WorkflowError('INVALID_REQUIREMENT_IDS', 422);
  }
  for (const requirementId of p.requirementIds) {
    const r = await row(client, 'visit_requirements', tenant, id(requirementId));
    if (p.decision === 'accepted') {
      await linkEvidence(client, tenant, r, v.id, review.id);
    } else {
      await workForRequirement(client, tenant, r, 'replace');
    }
  }
  await update(client, 'documents', tenant, d.id, {});
  return commandResult(review.id, String(p.decision), {
    documentId: d.id,
    documentVersionId: v.id,
  });
}

export const documentCommands: CommandHandlers = {
  'documents.current-version': selectCurrentVersion,
  'documents.archive': changeArchiveState,
  'documents.restore': changeArchiveState,
  'documents.review': reviewDocument,
};
