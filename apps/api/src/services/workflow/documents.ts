import { randomUUID } from 'node:crypto';
import type { TenantContext } from '../../middleware/tenant-context.js';
import { WorkflowError, id } from '../../workflow/policy.js';
import { readPrivate, sha256, storePrivate } from '../../workflow/storage.js';
import { type QueryClient, row, scoped } from '../../workflow/transaction.js';
import { recordWorkflowAudit } from '../workflow-audit.js';
import { currentIsoTime, insert, update } from './records.js';

export async function createGeneratedDocument(
  client: QueryClient,
  tenant: TenantContext,
  input: {
    patientId: string;
    documentTypeId: string;
    title: string;
    source: string;
    bytes: Buffer;
    templateVersionId?: string;
    sourceVersionId?: string;
    documentId?: string;
    requestId?: string;
    structuredAnswers?: Record<string, unknown>;
    answersSchemaVersion?: number;
    rendererReference?: string;
  },
) {
  const objectId = randomUUID(),
    storageKey = objectId + '.pdf';
  await storePrivate(storageKey, input.bytes);
  const file = await insert(client, 'file_objects', tenant, {
    id: objectId,
    patient_id: input.patientId,
    ...(input.requestId ? { request_id: input.requestId } : {}),
    storage_key: storageKey,
    storage_version: sha256(input.bytes),
    original_filename: input.title.replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 100) + '.pdf',
    declared_media_type: 'application/pdf',
    detected_media_type: 'application/pdf',
    expected_bytes: input.bytes.length,
    actual_bytes: input.bytes.length,
    sha256: sha256(input.bytes),
    status: 'available',
    upload_expires_at: currentIsoTime(),
    uploaded_at: currentIsoTime(),
    verified_at: currentIsoTime(),
    scan_verdict: 'clean',
    scan_reference: input.rendererReference ?? 'careiq-trusted-pdf-renderer-v1',
  });
  const document = input.documentId
    ? await row(client, 'documents', tenant, input.documentId)
    : await insert(client, 'documents', tenant, {
        patient_id: input.patientId,
        ...(input.requestId ? { request_id: input.requestId } : {}),
        document_type_id: input.documentTypeId,
        title: input.title,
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
    patient_id: input.patientId,
    ...(input.requestId ? { request_id: input.requestId } : {}),
    document_id: document.id,
    version_number: versionNumber,
    source: input.source,
    template_version_id: input.templateVersionId ?? null,
    source_version_id: input.sourceVersionId ?? null,
    file_object_id: file.id,
    received_at: currentIsoTime(),
    completed_at: currentIsoTime(),
    created_by_actor_id: tenant.userId,
    content_hash: sha256(input.bytes),
    ...(input.structuredAnswers
      ? {
          structured_answers: JSON.stringify(input.structuredAnswers),
          answers_schema_version: input.answersSchemaVersion ?? 1,
        }
      : {}),
  });
  await update(client, 'documents', tenant, document.id, { current_version_id: version.id });
  return { document, version, file };
}

export async function documentContent(
  tenant: TenantContext,
  versionId: string,
  requestId: string,
  purpose = 'view',
) {
  return scoped(
    tenant,
    async (client) => {
      const v = await row(client, 'document_versions', tenant, id(versionId), false);
      const d = await row(client, 'documents', tenant, v.document_id, false);
      const f = await row(client, 'file_objects', tenant, v.file_object_id, false);
      if (d.archived_at || f.status !== 'available') {
        throw new WorkflowError('DOCUMENT_UNAVAILABLE', 409);
      }
      const auditId = await recordWorkflowAudit(client, tenant, {
        action: 'documents.access.authorized',
        entityType: 'document_version',
        entityId: v.id,
        requestId,
        metadata: { purpose },
        resources: [
          { resourceType: 'document', resourceId: d.id, patientId: v.patient_id },
          { resourceType: 'document_version', resourceId: v.id, patientId: v.patient_id },
        ],
      });
      const grant = await insert(client, 'document_access_grants', tenant, {
        patient_id: v.patient_id,
        document_version_id: v.id,
        file_object_id: f.id,
        actor_user_id: tenant.userId,
        purpose,
        expires_at: new Date(Date.now() + 60000),
        issuing_audit_event_id: auditId,
      });
      const bytes = await readPrivate(f.storage_key);
      if (sha256(bytes) !== f.sha256) {
        throw new WorkflowError('STORAGE_INTEGRITY_FAILURE', 503);
      }
      return {
        bytes,
        contentType: f.detected_media_type,
        filename: f.original_filename,
        grantId: grant.id,
        versionId: v.id,
        fileObjectId: f.id,
        patientId: v.patient_id,
      };
    },
    requestId,
  );
}

export async function observeContent(
  tenant: TenantContext,
  result: {
    grantId: string;
    versionId: string;
    fileObjectId: string;
    patientId: string;
  },
  byteCount: number,
  success: boolean,
  requestId: string,
) {
  return scoped(
    tenant,
    async (client) => {
      const auditId = await recordWorkflowAudit(client, tenant, {
        action: 'documents.transfer.observed',
        entityType: 'document_version',
        entityId: result.versionId,
        requestId,
        outcome: success ? 'succeeded' : 'unknown',
        metadata: {
          observer: 'gateway',
          byteCount,
          result: success ? 'response_completed' : 'disconnected',
        },
        resources: [
          {
            resourceType: 'document_version',
            resourceId: result.versionId,
            patientId: result.patientId,
          },
        ],
      });
      await insert(client, 'file_access_observations', tenant, {
        patient_id: result.patientId,
        access_grant_id: result.grantId,
        file_object_id: result.fileObjectId,
        document_version_id: result.versionId,
        observer: 'gateway',
        provider_event_id: randomUUID(),
        observed_at: currentIsoTime(),
        result: success ? 'response_completed' : 'disconnected',
        bytes_transferred: byteCount,
        audit_event_id: auditId,
      });
    },
    requestId,
  );
}
