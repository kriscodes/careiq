import { randomUUID } from 'node:crypto';
import { pool } from '../../db/client.js';
import {
  WorkflowError,
  body,
  checkRevision,
  fingerprint,
  requestKey,
  text,
} from '../../workflow/policy.js';
import { readPrivate, renderSigned, sha256, storePrivate } from '../../workflow/storage.js';
import { row } from '../../workflow/transaction.js';
import { recordWorkflowAudit } from '../workflow-audit.js';
import { createGeneratedDocument } from './documents.js';
import { patientTransaction } from './patient-session.js';
import { currentIsoTime, insert, update } from './records.js';

export async function patientCompletion(
  token: string,
  input: unknown,
  key: string,
  requestId: string,
) {
  key = requestKey(key);
  const p = body(input, ['expectedRevision', 'sourceSha256', 'consent', 'fields']);
  const receipt = (
    await pool.query('SELECT careiq_patient_completion_receipt($1) AS receipt', [
      sha256(Buffer.from(token)),
    ])
  ).rows[0]?.receipt;
  if (receipt) {
    if (receipt.commandFingerprint !== fingerprint({ key, packetId: receipt.packetId, input: p })) {
      throw new WorkflowError('IDEMPOTENCY_KEY_REUSED', 409);
    }
    return {
      id: receipt.requestId,
      state: 'completed',
      operationId: receipt.operationId,
      documentVersionId: receipt.documentVersionId,
      staffReviewState: 'pending',
      certificateSignatureApplied: false,
    };
  }
  return patientTransaction(token, true, async (client, t, access) => {
    const request = await row(client, 'document_requests', t, access.request_id);
    if (
      !['signature', 'form_completion'].includes(request.purpose) ||
      (request.purpose === 'form_completion' && request.form_completion_policy !== 'form_then_sign')
    ) {
      throw new WorkflowError('SIGNATURE_REQUEST_REQUIRED', 409);
    }
    if (request.purpose === 'form_completion') {
      await (
        await import('../patient-paperwork.service.js')
      ).requireFormSignerAuthority(client, request.id);
    }
    const packet = (
      await client.query('SELECT * FROM signature_packets WHERE request_id=$1 FOR UPDATE', [
        request.id,
      ])
    ).rows[0];
    if (!packet) {
      throw new WorkflowError('FORM_REVIEW_NOT_READY', 409);
    }
    checkRevision(packet, Number(p.expectedRevision));
    if (packet.state !== 'pending') {
      throw new WorkflowError('SIGNATURE_TERMINAL', 409);
    }
    const source = await row(client, 'document_versions', t, packet.source_version_id);
    const sourceFile = await row(client, 'file_objects', t, source.file_object_id);
    const document = await row(client, 'documents', t, source.document_id);
    if (
      document.archived_at ||
      document.current_version_id !== source.id ||
      sourceFile.status !== 'available' ||
      p.sourceSha256 !== sourceFile.sha256
    ) {
      throw new WorkflowError('SIGNATURE_SOURCE_CONFLICT', 409);
    }
    const consent = body(p.consent, ['accepted', 'textVersion']);
    if (consent.accepted !== true || consent.textVersion !== packet.consent_text_version) {
      throw new WorkflowError('CONSENT_REQUIRED', 422);
    }
    if (!Array.isArray(p.fields) || !p.fields.length || p.fields.length > 30) {
      throw new WorkflowError('INVALID_SIGNATURE_FIELDS', 422);
    }
    const expected = (
      await client.query('SELECT * FROM signature_fields WHERE packet_id=$1', [packet.id])
    ).rows;
    const keys = new Set<string>();
    const fields = p.fields.map((raw) => {
      const f = body(raw, ['key', 'type', 'value']);
      const key = text(f.key, 'key', 64)!;
      const spec = expected.find((e) => e.field_key === key);
      if (
        keys.has(key) ||
        !spec ||
        !(
          spec.field_type === 'signature'
            ? ['typed_signature', 'drawn_signature']
            : spec.field_type === 'name'
              ? ['text']
              : spec.field_type === 'initials'
                ? ['typed_signature', 'drawn_signature']
                : [spec.field_type]
        ).includes(String(f.type))
      ) {
        throw new WorkflowError('INVALID_SIGNATURE_FIELDS', 422);
      }
      keys.add(key);
      const value = text(f.value, 'value', f.type === 'drawn_signature' ? 150000 : 2000)!;
      return { key, type: String(f.type), value };
    });
    if (expected.some((e) => e.required && !fields.some((f) => f.key === e.field_key))) {
      throw new WorkflowError('REQUIRED_SIGNATURE_FIELD', 422);
    }
    const verificationMethod =
      request.purpose === 'form_completion' ? 'patient_request_link' : 'email_link';
    const evidence = {
      schemaVersion: request.purpose === 'form_completion' ? 2 : 1,
      requestId: request.id,
      packetId: packet.id,
      sessionId: access.session_id,
      completedAt: currentIsoTime(),
      sourceSha256: sourceFile.sha256,
      consentTextVersion: packet.consent_text_version,
      consentText: packet.consent_text,
      consentHash: packet.consent_hash,
      verificationMethod,
      assurance: 'link_possession',
      renderer: 'careiq-electronic-signature-renderer-v1',
      certificateSignatureApplied: false,
      fields,
    };
    const sourceBytes = await readPrivate(sourceFile.storage_key);
    if (sha256(sourceBytes) !== sourceFile.sha256) {
      throw new WorkflowError('STORAGE_INTEGRITY_FAILURE', 503);
    }
    const output = await renderSigned(sourceBytes, evidence, fields);
    const generated = await createGeneratedDocument(client, t, {
      patientId: access.patient_id,
      documentTypeId: document.document_type_id,
      title: document.title,
      source: 'signed_output',
      bytes: output,
      templateVersionId: source.template_version_id ?? undefined,
      sourceVersionId: source.id,
      documentId: document.id,
      requestId: request.id,
    });
    let authorityDecision: Record<string, unknown> | undefined;
    let authorityAuditId: string | undefined;
    if (request.purpose === 'form_completion') {
      await (
        await import('../patient-paperwork.service.js')
      ).requireFormSignerAuthority(client, request.id);
      // Retain the local eligibility decision; link possession remains the identity assurance.
      const decision = {
        policyVersion: 'careiq-adult-self-location-calendar-v1',
        evaluatedAt: currentIsoTime(),
        decision: 'eligible',
        relationship: 'self',
        minimumAge: 18,
        maximumAgeExclusive: 130,
        independentIdentityVerification: false,
        practiceId: t.practiceId,
        locationId: t.locationId,
        patientId: access.patient_id,
        requestId: request.id,
        packetId: packet.id,
        sourceVersionId: source.id,
        sourceSha256: sourceFile.sha256,
      };
      authorityAuditId = await recordWorkflowAudit(client, t, {
        action: 'signatures.authority.verified',
        entityType: 'signature_packet',
        entityId: packet.id,
        actorType: 'patient_session',
        requestId,
        authorization: {
          policyVersion: decision.policyVersion,
          evaluatedAt: decision.evaluatedAt,
          decision: decision.decision,
          independentIdentityVerification: false,
        },
        metadata: {
          policyVersion: decision.policyVersion,
          result: decision.decision,
          sourceHash: sourceFile.sha256,
          requestId: request.id,
        },
        resources: [
          { resourceType: 'request', resourceId: request.id, patientId: access.patient_id },
          { resourceType: 'document_version', resourceId: source.id, patientId: access.patient_id },
        ],
      });
      authorityDecision = {
        ...decision,
        auditEventId: authorityAuditId,
        decisionHash: fingerprint(decision),
      };
    }
    const evidenceBytes = Buffer.from(
        JSON.stringify(
          {
            ...evidence,
            ...(authorityDecision ? { authorityDecision } : {}),
            outputSha256: sha256(output),
          },
          null,
          2,
        ),
      ),
      evidenceId = randomUUID(),
      evidenceKey = evidenceId + '.json';
    await storePrivate(evidenceKey, evidenceBytes);
    const evidenceObject = await insert(client, 'file_objects', t, {
      id: evidenceId,
      patient_id: access.patient_id,
      request_id: request.id,
      storage_key: evidenceKey,
      storage_version: sha256(evidenceBytes),
      original_filename: 'signature-evidence.json',
      declared_media_type: 'application/json',
      detected_media_type: 'application/json',
      expected_bytes: evidenceBytes.length,
      actual_bytes: evidenceBytes.length,
      sha256: sha256(evidenceBytes),
      status: 'available',
      upload_expires_at: currentIsoTime(),
      uploaded_at: currentIsoTime(),
      verified_at: currentIsoTime(),
      scan_verdict: 'clean',
      scan_reference: 'careiq-trusted-evidence-renderer-v1',
    });
    const operation = await insert(client, 'workflow_operations', t, {
      patient_request_id: request.id,
      operation_type: 'signature_completion',
      initiating_actor_type: 'patient_session',
      initiating_actor_id: access.session_id,
      target_type: 'signature_packet',
      target_id: packet.id,
      command_fingerprint: fingerprint({ key, packetId: packet.id, input: p }),
      state: 'succeeded',
      request_id: requestId,
      started_at: evidence.completedAt,
      completed_at: currentIsoTime(),
      result_type: 'document_version',
      result_id: generated.version.id,
    });
    const auditId = await recordWorkflowAudit(client, t, {
      action: 'signatures.completed',
      entityType: 'signature_packet',
      entityId: packet.id,
      actorType: 'patient_session',
      operationId: operation.id,
      requestId,
      ...(authorityAuditId ? { causationEventId: authorityAuditId } : {}),
      metadata: {
        sourceHash: sourceFile.sha256,
        outputHash: sha256(output),
        consentHash: packet.consent_hash,
        verificationMethod,
        assurance: 'link_possession',
      },
      resources: [
        { resourceType: 'request', resourceId: request.id, patientId: access.patient_id },
        {
          resourceType: 'document_version',
          resourceId: generated.version.id,
          patientId: access.patient_id,
        },
      ],
    });
    await insert(client, 'job_runs', t, {
      operation_id: operation.id,
      job_type: 'signature_completion',
      job_version: 'careiq-electronic-signature-renderer-v1',
      attempt: 1,
      executor_id: 'careiq-local-renderer',
      fencing_token: randomUUID(),
      started_at: evidence.completedAt,
      finished_at: currentIsoTime(),
      state: 'succeeded',
      input_references: JSON.stringify({
        sourceVersionId: source.id,
        sourceHash: sourceFile.sha256,
        consentHash: packet.consent_hash,
      }),
      output_references: JSON.stringify({
        outputVersionId: generated.version.id,
        outputHash: sha256(output),
        evidenceObjectId: evidenceObject.id,
        evidenceHash: sha256(evidenceBytes),
      }),
      audit_event_id: auditId,
    });
    for (const field of fields) {
      await client.query(
        'UPDATE signature_fields SET entered_value=$2,signed_at=now(),revision=revision+1 WHERE packet_id=$1 AND field_key=$3',
        [packet.id, field.value, field.key],
      );
    }
    await insert(client, 'signature_events', t, {
      patient_id: access.patient_id,
      packet_id: packet.id,
      audit_event_id: auditId,
      event_type: 'completed',
      actor_type: 'patient_session',
      actor_id: access.session_id,
      patient_session_id: access.session_id,
      source_hash: sourceFile.sha256,
      consent_hash: packet.consent_hash,
      evidence_metadata: JSON.stringify({
        outputHash: sha256(output),
        evidenceHash: sha256(evidenceBytes),
        renderer: 'careiq-electronic-signature-renderer-v1',
        ...(authorityDecision ? { authorityDecision } : {}),
      }),
    });
    await update(client, 'signature_packets', t, packet.id, {
      state: 'completed',
      output_version_id: generated.version.id,
      evidence_object_id: evidenceObject.id,
      completed_at: currentIsoTime(),
    });
    await client.query(
      "UPDATE document_request_items SET fulfilled_version_id=$2,state='fulfilled',is_open=false,revision=revision+1 WHERE request_id=$1 AND is_open",
      [request.id, generated.version.id],
    );
    await (
      await import('../patient-paperwork.service.js')
    ).publishCompletedPaperwork(client, t, request, generated.version, requestId, { signed: true });
    // This terminal write is last: the restricted DB context ceases to grant access immediately.
    await client.query("SELECT careiq_patient_close_request('completed')");
    return {
      id: request.id,
      state: 'completed',
      operationId: operation.id,
      documentVersionId: generated.version.id,
      staffReviewState: 'pending',
      certificateSignatureApplied: false,
    };
  });
}
