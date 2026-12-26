import { randomUUID } from 'node:crypto';
import type { TenantContext } from '../../middleware/tenant-context.js';
import { WorkflowError, body, fingerprint, id, text } from '../../workflow/policy.js';
import {
  detectType,
  maximumFileBytes,
  readPrivate,
  scanPrivate,
  sha256,
  storePrivate,
} from '../../workflow/storage.js';
import { type CommandContext, type QueryClient, row, scoped } from '../../workflow/transaction.js';
import { recordWorkflowAudit } from '../workflow-audit.js';
import { commandResult, currentIsoTime, insert, tenantScope, update } from './records.js';
import { workForRequirement } from './requirements.js';

export async function reserveUpload(
  client: QueryClient,
  tenant: TenantContext,
  patientTarget: string,
  p: Record<string, unknown>,
  requestId?: string,
  patientSessionId?: string,
) {
  const patientId = id(patientTarget || p.patientId, 'patientId');
  if (!requestId) {
    await row(client, 'patients', tenant, patientId);
  }
  const documentTypeId = id(p.documentTypeId, 'documentTypeId');
  if (!requestId) {
    await row(client, 'document_types', tenant, documentTypeId, false, true);
  }
  const file = body(p.file, ['name', 'contentType', 'sizeBytes', 'sha256']);
  const filename = text(file.name, 'file.name', 240)!;
  if (
    !['application/pdf', 'image/png', 'image/jpeg'].includes(String(file.contentType)) ||
    !Number.isSafeInteger(file.sizeBytes) ||
    Number(file.sizeBytes) < 1 ||
    Number(file.sizeBytes) > maximumFileBytes ||
    typeof file.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(file.sha256)
  ) {
    throw new WorkflowError('INVALID_FILE', 422);
  }
  if (p.requirementId && !requestId) {
    const requirement = await row(client, 'visit_requirements', tenant, id(p.requirementId), false);
    if (requirement.patient_id !== patientId || requirement.document_type_id !== documentTypeId) {
      throw new WorkflowError('REQUIREMENT_SCOPE_MISMATCH', 422);
    }
  }
  let document;
  if (p.existingDocumentId) {
    document = await row(client, 'documents', tenant, id(p.existingDocumentId));
    if (
      document.patient_id !== patientId ||
      document.document_type_id !== documentTypeId ||
      document.archived_at
    ) {
      throw new WorkflowError('DOCUMENT_SCOPE_MISMATCH', 422);
    }
    if (document.current_version_id !== (p.baseVersionId ?? null)) {
      throw new WorkflowError('BASE_VERSION_CONFLICT', 409);
    }
  } else {
    document = await insert(client, 'documents', tenant, {
      patient_id: patientId,
      document_type_id: documentTypeId,
      title: text(p.title ?? filename, 'title', 240),
      ...(requestId ? { request_id: requestId } : {}),
    });
  }
  const objectId = randomUUID(),
    expiresAt = new Date(Date.now() + 10 * 60000);
  const object = await insert(client, 'file_objects', tenant, {
    id: objectId,
    patient_id: patientId,
    ...(requestId ? { request_id: requestId } : {}),
    storage_key: objectId + '.bin',
    original_filename: filename,
    declared_media_type: file.contentType,
    expected_bytes: file.sizeBytes,
    upload_expires_at: expiresAt,
  });
  const versionNumber = Number(
    (
      await client.query(
        'SELECT coalesce(max(version_number),0)+1 AS next FROM document_versions WHERE document_id=$1',
        [document.id],
      )
    ).rows[0].next,
  );
  const version = await insert(client, 'document_versions', tenant, {
    patient_id: patientId,
    ...(requestId ? { request_id: requestId } : {}),
    document_id: document.id,
    version_number: versionNumber,
    source: patientSessionId ? 'patient_upload' : 'staff_upload',
    file_object_id: object.id,
    created_by_actor_id: tenant.userId,
  });
  const session = await insert(client, 'upload_sessions', tenant, {
    patient_id: patientId,
    ...(requestId ? { request_id: requestId } : {}),
    document_id: document.id,
    document_version_id: version.id,
    base_version_id: document.current_version_id ?? null,
    file_object_id: object.id,
    actor_user_id: patientSessionId ? null : tenant.userId,
    patient_session_id: patientSessionId ?? null,
    declared_size_bytes: file.sizeBytes,
    declared_sha256: file.sha256,
    declared_media_type: file.contentType,
    expires_at: expiresAt,
  });
  return commandResult(session.id, 'reserved', {
    documentId: document.id,
    documentVersionId: version.id,
    uploadSessionId: session.id,
    upload: {
      method: 'PUT',
      url: `/api/v1/locations/${tenant.locationId}/workflow/upload-sessions/${session.id}/content`,
      headers: { 'Content-Type': String(file.contentType) },
      expiresAt: expiresAt.toISOString(),
    },
  });
}

export async function putUpload(
  tenant: TenantContext,
  sessionId: string,
  bytes: Buffer,
  requestId: string,
) {
  return scoped(
    tenant,
    async (client) => {
      const session = await row(client, 'upload_sessions', tenant, id(sessionId));
      const object = await row(client, 'file_objects', tenant, session.file_object_id);
      if (session.completed_at || new Date(session.expires_at) <= new Date()) {
        throw new WorkflowError('UPLOAD_EXPIRED', 410);
      }
      if (
        bytes.length !== Number(session.declared_size_bytes) ||
        bytes.length > maximumFileBytes ||
        sha256(bytes) !== session.declared_sha256 ||
        detectType(bytes) !== session.declared_media_type
      ) {
        throw new WorkflowError('UPLOAD_INTEGRITY_MISMATCH', 422);
      }
      await storePrivate(object.storage_key, bytes);
      if (object.status === 'reserved') {
        await update(client, 'file_objects', tenant, object.id, {
          status: 'uploaded',
          uploaded_at: currentIsoTime(),
          actual_bytes: bytes.length,
          sha256: sha256(bytes),
          detected_media_type: detectType(bytes),
          storage_version: sha256(bytes),
        });
      }
      await recordWorkflowAudit(client, tenant, {
        action: 'uploads.bytes.received',
        entityType: 'upload_session',
        entityId: session.id,
        requestId,
        metadata: { byteCount: bytes.length, sourceHash: sha256(bytes) },
        resources: [
          {
            resourceType: 'document_version',
            resourceId: session.document_version_id,
            patientId: session.patient_id,
          },
        ],
      });
      return commandResult(session.id, 'uploaded');
    },
    requestId,
  );
}

export async function completeUpload(
  client: QueryClient,
  tenant: TenantContext,
  sessionId: string,
  p: Record<string, unknown>,
  context: CommandContext,
  patientRequestId?: string,
) {
  const session = await row(client, 'upload_sessions', tenant, sessionId);
  const object = await row(client, 'file_objects', tenant, session.file_object_id);
  if (session.completed_at) {
    throw new WorkflowError('UPLOAD_ALREADY_COMPLETED', 409);
  }
  if (new Date(session.expires_at) <= new Date()) {
    throw new WorkflowError('UPLOAD_EXPIRED', 410);
  }
  if (!['uploaded', 'quarantined'].includes(object.status)) {
    throw new WorkflowError('UPLOAD_NOT_RECEIVED', 409);
  }
  const bytes = await readPrivate(object.storage_key);
  if (
    bytes.length !== Number(session.declared_size_bytes) ||
    sha256(bytes) !== session.declared_sha256 ||
    (p.sha256 !== undefined && p.sha256 !== sha256(bytes)) ||
    (p.sizeBytes !== undefined && Number(p.sizeBytes) !== bytes.length) ||
    detectType(bytes) !== session.declared_media_type
  ) {
    throw new WorkflowError('UPLOAD_INTEGRITY_MISMATCH', 422);
  }
  const operation = await insert(client, 'workflow_operations', tenant, {
    ...(patientRequestId ? { patient_request_id: patientRequestId } : {}),
    operation_type: 'document_scan',
    initiating_actor_id: tenant.userId,
    target_type: 'upload_session',
    target_id: session.id,
    command_fingerprint: fingerprint({ sessionId, sha256: sha256(bytes) }),
    state: 'running',
    request_id: context.requestId,
    started_at: currentIsoTime(),
  });
  const attempt = Number(
    (
      await client.query(
        'SELECT coalesce(max(attempt),0)+1 AS next FROM file_scan_runs WHERE file_object_id=$1',
        [object.id],
      )
    ).rows[0].next,
  );
  const job = await insert(client, 'job_runs', tenant, {
    operation_id: operation.id,
    job_type: 'document_scan',
    job_version: 'v1',
    attempt: 1,
    executor_id: 'careiq-local-scanner',
    fencing_token: randomUUID(),
    input_references: JSON.stringify({ fileObjectId: object.id, sha256: sha256(bytes) }),
  });
  const scan = await scanPrivate(object.storage_key);
  const auditId = await recordWorkflowAudit(client, tenant, {
    action: 'uploads.scan.result',
    entityType: 'file_object',
    entityId: object.id,
    operationId: operation.id,
    metadata: {
      result: scan.verdict,
      failureCode: scan.failureCode ?? null,
      sourceHash: sha256(bytes),
      attempt,
    },
    resources: [
      {
        resourceType: 'document_version',
        resourceId: session.document_version_id,
        patientId: session.patient_id,
      },
    ],
  });
  await insert(client, 'file_scan_runs', tenant, {
    patient_id: session.patient_id,
    file_object_id: object.id,
    job_run_id: job.id,
    attempt,
    scanner_version: scan.scanner,
    ruleset_version: 'local-v1',
    verified_storage_version: object.storage_version,
    verified_sha256: sha256(bytes),
    completed_at: currentIsoTime(),
    verdict: scan.verdict,
    failure_code: scan.failureCode ?? null,
    audit_event_id: auditId,
  });
  const available = scan.verdict === 'clean';
  await update(client, 'file_objects', tenant, object.id, {
    status: available ? 'available' : scan.verdict === 'unsafe' ? 'rejected' : 'quarantined',
    scan_verdict: scan.verdict,
    scan_reference: scan.scanner,
    verified_at: currentIsoTime(),
  });
  await update(client, 'job_runs', tenant, job.id, {
    state: available ? 'succeeded' : 'failed',
    finished_at: currentIsoTime(),
    failure_code: scan.failureCode ?? null,
    audit_event_id: auditId,
  });
  await update(client, 'workflow_operations', tenant, operation.id, {
    state: available ? 'succeeded' : 'failed',
    completed_at: currentIsoTime(),
    result_type: 'document_version',
    result_id: session.document_version_id,
    failure_code: scan.failureCode ?? null,
  });
  if (available) {
    await update(client, 'upload_sessions', tenant, session.id, { completed_at: currentIsoTime() });
    const document = await row(client, 'documents', tenant, session.document_id);
    if (document.current_version_id === (session.base_version_id ?? null)) {
      await update(client, 'documents', tenant, document.id, {
        current_version_id: session.document_version_id,
      });
    }
    const requirements = (
      await client.query(
        "SELECT * FROM visit_requirements WHERE practice_id=$1 AND location_id=$2 AND patient_id=$3 AND document_type_id=$4 AND lifecycle_state='active'",
        [...tenantScope(tenant), session.patient_id, document.document_type_id],
      )
    ).rows;
    for (const r of requirements) {
      await workForRequirement(client, tenant, r, 'review');
    }
  }
  const head = available
    ? await row(client, 'documents', tenant, session.document_id, false)
    : null;
  return commandResult(session.id, available ? 'available' : 'quarantined', {
    promotion: available
      ? head.current_version_id === session.document_version_id
        ? 'current'
        : 'requires_resolution'
      : 'not_available',
    operationId: operation.id,
    documentId: session.document_id,
    documentVersionId: session.document_version_id,
    failureCode: scan.failureCode ?? null,
    statusUrl: `/api/v1/locations/${tenant.locationId}/workflow/operations/${operation.id}`,
  });
}
