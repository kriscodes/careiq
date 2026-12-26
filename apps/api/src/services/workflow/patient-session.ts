import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from '../../db/client.js';
import type { TenantContext } from '../../middleware/tenant-context.js';
import {
  WorkflowError,
  body,
  camel,
  fingerprint,
  requestKey,
  text,
} from '../../workflow/policy.js';
import { readPrivate, sha256 } from '../../workflow/storage.js';
import { type QueryClient, row } from '../../workflow/transaction.js';
import { recordWorkflowAudit } from '../workflow-audit.js';
import { currentIsoTime, insert, tenantScope, update } from './records.js';

export async function patientTransaction<T>(
  token: string,
  isSession: boolean,
  callback: (client: PoolClient, tenant: TenantContext, access: any) => Promise<T>,
): Promise<T> {
  if (!/^[A-Za-z0-9_-]{40,100}$/.test(token)) {
    throw new WorkflowError('PATIENT_LINK_UNAVAILABLE', 410);
  }
  const hash = sha256(Buffer.from(token));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize one-time exchanges across API processes before resolving an unused grant.
    if (!isSession) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        'patient-grant-exchange:' + hash,
      ]);
    }
    await client.query(
      "SELECT set_config('app.patient_token_hash',$1,true),set_config('app.patient_is_session',$2,true)",
      [hash, isSession ? 'true' : 'false'],
    );
    const access = (
      await client.query('SELECT careiq_resolve_patient_access($1,$2) AS context', [
        hash,
        isSession,
      ])
    ).rows[0]?.context;
    if (!access) {
      throw new WorkflowError('PATIENT_LINK_UNAVAILABLE', 410);
    }
    await client.query(
      "SELECT set_config('app.practice_id',$1,true),set_config('app.location_id',$2,true),set_config('app.actor_user_id',$3,true)",
      [access.practice_id, access.location_id, access.session_id ?? access.grant_id],
    );
    const t: TenantContext = {
      practiceId: access.practice_id,
      locationId: access.location_id,
      userId: access.session_id ?? access.grant_id,
      orgId: '',
    };
    const result = await callback(client, t, access);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function exchangePatientSession(input: unknown, requestId: string) {
  const p = body(input, ['token']);
  const token = text(p.token, 'token', 100)!;
  return patientTransaction(token, false, async (client, t, access) => {
    const request = await row(client, 'document_requests', t, access.request_id, false);
    const verificationMethod =
      request.purpose === 'form_completion' ? 'patient_request_link' : 'email_link';
    const sessionToken = randomBytes(32).toString('base64url'),
      expiresAt = new Date(
        Math.min(Date.now() + 60 * 60000, new Date(access.expires_at).getTime()),
      );
    const session = await insert(client, 'patient_sessions', t, {
      patient_id: access.patient_id,
      request_id: access.request_id,
      grant_id: access.grant_id,
      token_hash: sha256(Buffer.from(sessionToken)),
      request_revision: access.request_revision,
      expires_at: expiresAt,
      verification_method: verificationMethod,
      assurance: 'link_possession',
    });
    await client.query(
      "SELECT set_config('app.patient_token_hash',$1,true),set_config('app.patient_is_session','true',true)",
      [sha256(Buffer.from(sessionToken))],
    );
    await recordWorkflowAudit(client, t, {
      action: 'patient_sessions.exchanged',
      entityType: 'patient_session',
      entityId: session.id,
      actorType: 'patient_session',
      requestId,
      metadata: { verificationMethod, assurance: 'link_possession' },
      resources: [
        { resourceType: 'request', resourceId: access.request_id, patientId: access.patient_id },
      ],
    });
    await update(client, 'patient_access_grants', t, access.grant_id, {
      consumed_at: currentIsoTime(),
    });
    return { sessionToken, requestId: access.request_id, expiresAt: expiresAt.toISOString() };
  });
}

export async function patientRequest(token: string, requestId: string) {
  return patientTransaction(token, true, async (client, t, access) => {
    const request = await row(client, 'document_requests', t, access.request_id, false);
    const packet = (
      await client.query('SELECT * FROM signature_packets WHERE request_id=$1', [request.id])
    ).rows[0];
    const items = (
      await client.query(
        'SELECT id,requirement_id,document_type_id,state,source_version_id,fulfilled_version_id FROM document_request_items WHERE request_id=$1',
        [request.id],
      )
    ).rows;
    let signature = null;
    if (packet) {
      const source = await row(client, 'document_versions', t, packet.source_version_id, false);
      const file = await row(client, 'file_objects', t, source.file_object_id, false);
      const fields = (
        await client.query(
          'SELECT field_key,field_type,required FROM signature_fields WHERE packet_id=$1 ORDER BY field_key',
          [packet.id],
        )
      ).rows;
      signature = {
        packetId: packet.id,
        revision: Number(packet.revision),
        sourceSha256: file.sha256,
        consentText: packet.consent_text,
        consentTextVersion: packet.consent_text_version,
        verificationMethod:
          request.purpose === 'form_completion' ? 'patient_request_link' : 'email_link',
        assurance: 'link_possession',
        fields: fields.map((f) => ({
          key: f.field_key,
          type: f.field_type === 'signature' ? 'typed_signature' : f.field_type,
          required: f.required,
        })),
      };
    }
    await recordWorkflowAudit(client, t, {
      action: 'patient_requests.read',
      entityType: 'request',
      entityId: request.id,
      actorType: 'patient_session',
      requestId,
      resources: [
        { resourceType: 'request', resourceId: request.id, patientId: access.patient_id },
      ],
    });
    const form =
      request.purpose === 'form_completion'
        ? await (
            await import('../patient-paperwork.service.js')
          ).getPatientFormProjection(client, t, access)
        : null;
    return {
      id: request.id,
      purpose: request.purpose,
      state: request.state,
      revision: Number(request.revision),
      recipientName: request.recipient_name,
      dueAt: request.due_at,
      expiresAt: request.expires_at,
      items: items.map(camel),
      signature,
      form,
    };
  });
}

export async function patientDocument(token: string, requestId: string) {
  return patientTransaction(token, true, async (client, t, access) => {
    const packet = (
      await client.query('SELECT * FROM signature_packets WHERE request_id=$1', [access.request_id])
    ).rows[0];
    if (!packet) {
      throw new WorkflowError('DOCUMENT_UNAVAILABLE', 404);
    }
    const v = await row(client, 'document_versions', t, packet.source_version_id, false);
    const f = await row(client, 'file_objects', t, v.file_object_id, false);
    if (f.status !== 'available') {
      throw new WorkflowError('DOCUMENT_UNAVAILABLE', 409);
    }
    const bytes = await readPrivate(f.storage_key);
    if (sha256(bytes) !== f.sha256) {
      throw new WorkflowError('STORAGE_INTEGRITY_FAILURE', 503);
    }
    await recordWorkflowAudit(client, t, {
      action: 'patient_documents.access_authorized',
      entityType: 'document_version',
      entityId: v.id,
      actorType: 'patient_session',
      requestId,
      resources: [
        { resourceType: 'document_version', resourceId: v.id, patientId: access.patient_id },
      ],
    });
    return { bytes, contentType: f.detected_media_type, filename: f.original_filename };
  });
}

export async function patientDecline(
  token: string,
  input: unknown,
  key: string,
  requestId: string,
) {
  key = requestKey(key);
  const p = body(input, ['reasonCode']);
  const receipt = (
    await pool.query('SELECT careiq_patient_command_receipt($1,$2) AS receipt', [
      sha256(Buffer.from(token)),
      key,
    ])
  ).rows[0]?.receipt;
  if (receipt) {
    if (
      receipt.operation !== 'patient_requests.decline' ||
      receipt.requestHash !==
        fingerprint({
          sessionId: receipt.sessionId,
          requestId: receipt.requestId,
          operation: 'patient_requests.decline',
          payload: p,
        })
    ) {
      throw new WorkflowError('IDEMPOTENCY_KEY_REUSED', 409);
    }
    return receipt.response;
  }
  return patientTransaction(token, true, async (client, t, access) => {
    const result = await patientCommand(
      client,
      t,
      access,
      key,
      'patient_requests.decline',
      p,
      async () => {
        const request = await row(client, 'document_requests', t, access.request_id);
        const reason = text(p.reasonCode, 'reasonCode', 80, true);
        await recordWorkflowAudit(client, t, {
          action: 'patient_requests.declined',
          entityType: 'request',
          entityId: request.id,
          actorType: 'patient_session',
          requestId,
          reasonCode: reason ?? 'patient_declined',
          resources: [
            { resourceType: 'request', resourceId: request.id, patientId: access.patient_id },
          ],
        });
        await client.query(
          "UPDATE document_request_items SET state='cancelled',is_open=false,revision=revision+1 WHERE request_id=$1 AND is_open",
          [request.id],
        );
        await client.query(
          "UPDATE signature_packets SET state='declined',revision=revision+1 WHERE request_id=$1 AND state='pending'",
          [request.id],
        );
        return { id: request.id, state: 'declined' };
      },
    );
    await client.query("SELECT careiq_patient_close_request('declined')");
    return result;
  });
}

export async function patientCommand<T extends Record<string, unknown>>(
  client: QueryClient,
  tenant: TenantContext,
  access: any,
  key: string,
  operation: string,
  payload: unknown,
  callback: () => Promise<T>,
): Promise<T> {
  key = requestKey(key);
  const requestHash = fingerprint({
    sessionId: access.session_id,
    requestId: access.request_id,
    operation,
    payload,
  });
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    access.session_id + ':' + key,
  ]);
  const previous = (
    await client.query(
      'SELECT request_hash,response FROM workflow_request_keys WHERE practice_id=$1 AND location_id=$2 AND actor_user_id=$3 AND request_key=$4',
      [...tenantScope(tenant), access.session_id, key],
    )
  ).rows[0];
  if (previous) {
    if (previous.request_hash !== requestHash) {
      throw new WorkflowError('IDEMPOTENCY_KEY_REUSED', 409);
    }
    return previous.response as T;
  }
  const result = await callback();
  await client.query(
    'INSERT INTO workflow_request_keys(practice_id,location_id,actor_user_id,request_key,request_hash,operation,target_id,response) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [
      ...tenantScope(tenant),
      access.session_id,
      key,
      requestHash,
      operation,
      access.request_id,
      JSON.stringify(
        Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'upload')),
      ),
    ],
  );
  return result;
}
