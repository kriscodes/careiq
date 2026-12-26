import { pool } from '../../db/client.js';
import { WorkflowError, body, fingerprint, id, requestKey } from '../../workflow/policy.js';
import { detectType, maximumFileBytes, sha256, storePrivate } from '../../workflow/storage.js';
import { row } from '../../workflow/transaction.js';
import { recordWorkflowAudit } from '../workflow-audit.js';
import { patientCommand, patientTransaction } from './patient-session.js';
import { commandResult, currentIsoTime, update } from './records.js';
import { completeUpload, reserveUpload } from './uploads.js';

export async function patientUploadReservation(
  token: string,
  input: unknown,
  key: string,
  requestId: string,
) {
  const p = body(input, ['requirementId', 'file']);
  return patientTransaction(token, true, async (client, t, access) =>
    patientCommand(client, t, access, key, 'patient_upload.reservation', p, async () => {
      const request = await row(client, 'document_requests', t, access.request_id);
      if (!['collection', 'replacement'].includes(request.purpose)) {
        throw new WorkflowError('COLLECTION_REQUEST_REQUIRED', 409);
      }
      const item = (
        await client.query(
          'SELECT * FROM document_request_items WHERE request_id=$1 AND requirement_id=$2 AND is_open FOR UPDATE',
          [request.id, id(p.requirementId)],
        )
      ).rows[0];
      if (!item) {
        throw new WorkflowError('REQUEST_ITEM_UNAVAILABLE', 404);
      }
      const result = await reserveUpload(
        client,
        t,
        access.patient_id,
        { documentTypeId: item.document_type_id, file: p.file },
        request.id,
        access.session_id,
      );
      await client.query(
        'UPDATE document_request_items SET source_version_id=$2,revision=revision+1 WHERE id=$1',
        [item.id, result.documentVersionId],
      );
      await recordWorkflowAudit(client, t, {
        action: 'patient_uploads.reserved',
        entityType: 'upload_session',
        entityId: result.id,
        actorType: 'patient_session',
        requestId,
        resources: [
          { resourceType: 'request', resourceId: request.id, patientId: access.patient_id },
          {
            resourceType: 'document_version',
            resourceId: String(result.documentVersionId),
            patientId: access.patient_id,
          },
        ],
      });
      return {
        ...result,
        upload: {
          ...(result.upload as Record<string, unknown>),
          url: `/api/v1/patient-workflows/uploads/${result.id}/content`,
        },
      };
    }),
  );
}

export async function patientUploadContent(
  token: string,
  sessionId: string,
  bytes: Buffer,
  requestId: string,
) {
  return patientTransaction(token, true, async (client, t, access) => {
    const request = await row(client, 'document_requests', t, access.request_id);
    if (!['collection', 'replacement'].includes(request.purpose)) {
      throw new WorkflowError('COLLECTION_REQUEST_REQUIRED', 409);
    }
    const session = await row(client, 'upload_sessions', t, id(sessionId));
    if (
      session.patient_session_id !== access.session_id ||
      session.request_id !== access.request_id
    ) {
      throw new WorkflowError('UPLOAD_UNAVAILABLE', 404);
    }
    const object = await row(client, 'file_objects', t, session.file_object_id);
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
      await update(client, 'file_objects', t, object.id, {
        status: 'uploaded',
        uploaded_at: currentIsoTime(),
        actual_bytes: bytes.length,
        sha256: sha256(bytes),
        detected_media_type: detectType(bytes),
        storage_version: sha256(bytes),
      });
    }
    await recordWorkflowAudit(client, t, {
      action: 'patient_uploads.bytes.received',
      entityType: 'upload_session',
      entityId: session.id,
      actorType: 'patient_session',
      requestId,
      metadata: { byteCount: bytes.length, sourceHash: sha256(bytes) },
      resources: [
        { resourceType: 'request', resourceId: access.request_id, patientId: access.patient_id },
      ],
    });
    return commandResult(session.id, 'uploaded');
  });
}

export async function patientUploadCompletion(
  token: string,
  sessionId: string,
  input: unknown,
  key: string,
  requestId: string,
) {
  key = requestKey(key);
  const p = body(input, ['sha256', 'sizeBytes']);
  const receipt = (
    await pool.query('SELECT careiq_patient_command_receipt($1,$2) AS receipt', [
      sha256(Buffer.from(token)),
      key,
    ])
  ).rows[0]?.receipt;
  if (receipt) {
    if (
      receipt.operation !== 'patient_upload.completion' ||
      receipt.requestHash !==
        fingerprint({
          sessionId: receipt.sessionId,
          requestId: receipt.requestId,
          operation: 'patient_upload.completion',
          payload: { sessionId, input: p },
        })
    ) {
      throw new WorkflowError('IDEMPOTENCY_KEY_REUSED', 409);
    }
    return { ...receipt.response, requestState: 'completed', staffReviewState: 'pending' };
  }
  return patientTransaction(token, true, async (client, t, access) => {
    const result = await patientCommand(
      client,
      t,
      access,
      key,
      'patient_upload.completion',
      { sessionId, input: p },
      async () => {
        const request = await row(client, 'document_requests', t, access.request_id);
        if (!['collection', 'replacement'].includes(request.purpose)) {
          throw new WorkflowError('COLLECTION_REQUEST_REQUIRED', 409);
        }
        const session = await row(client, 'upload_sessions', t, id(sessionId));
        if (
          session.patient_session_id !== access.session_id ||
          session.request_id !== access.request_id
        ) {
          throw new WorkflowError('UPLOAD_UNAVAILABLE', 404);
        }
        const result = await completeUpload(
          client,
          t,
          session.id,
          p,
          { requestId, idempotencyKey: key },
          access.request_id,
        );
        if (result.state === 'available') {
          const item = (
            await client.query(
              'SELECT * FROM document_request_items WHERE request_id=$1 AND source_version_id=$2 AND is_open FOR UPDATE',
              [access.request_id, result.documentVersionId],
            )
          ).rows[0];
          if (!item) {
            throw new WorkflowError('REQUEST_ITEM_UNAVAILABLE', 404);
          }
          await client.query('SELECT careiq_patient_fulfill_item($1,$2)', [
            item.id,
            result.documentVersionId,
          ]);
        }
        return result;
      },
    );
    const remaining = await client.query(
      "SELECT id FROM document_request_items WHERE request_id=$1 AND state<>'fulfilled'",
      [access.request_id],
    );
    if (!remaining.rowCount) {
      await recordWorkflowAudit(client, t, {
        action: 'patient_requests.completed',
        entityType: 'request',
        entityId: access.request_id,
        actorType: 'patient_session',
        requestId,
        resources: [
          { resourceType: 'request', resourceId: access.request_id, patientId: access.patient_id },
        ],
      });
      await client.query("SELECT careiq_patient_close_request('completed')");
      return { ...result, requestState: 'completed', staffReviewState: 'pending' };
    }
    return result;
  });
}
