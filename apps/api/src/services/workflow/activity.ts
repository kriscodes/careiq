import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { TenantContext } from '../../middleware/tenant-context.js';
import { WorkflowError, camel, concurrency, fingerprint, id } from '../../workflow/policy.js';
import { row, scoped } from '../../workflow/transaction.js';
import { listWorkflowActivity, recordWorkflowAudit } from '../workflow-audit.js';

const activityCursorSecret =
  process.env.CAREIQ_WORKFLOW_CURSOR_SECRET || randomBytes(32).toString('hex');

export async function activity(
  tenant: TenantContext,
  filters: Record<string, unknown>,
  requestId: string = randomUUID(),
) {
  if (
    Object.keys(filters).some(
      (key) => !['patientId', 'appointmentId', 'documentId', 'cursor', 'limit'].includes(key),
    )
  ) {
    throw new WorkflowError('INVALID_ACTIVITY_FILTER');
  }
  const selected = {
    patientId: filters.patientId ? id(filters.patientId) : undefined,
    appointmentId: filters.appointmentId ? id(filters.appointmentId) : undefined,
    documentId: filters.documentId ? id(filters.documentId) : undefined,
  };
  const limit = Number(filters.limit ?? 50);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new WorkflowError('INVALID_PAGINATION');
  }
  const binding = fingerprint({
    practiceId: tenant.practiceId,
    locationId: tenant.locationId,
    actor: tenant.userId,
    membershipId: tenant.membershipId,
    filters: selected,
    limit,
  });
  let beforeTime: string | undefined, beforeId: string | undefined;
  if (filters.cursor !== undefined) {
    try {
      if (typeof filters.cursor !== 'string' || filters.cursor.length > 4000) {
        throw new Error();
      }
      const [payload, signature, extra] = filters.cursor.split('.');
      const expected = createHmac('sha256', activityCursorSecret).update(payload).digest(),
        given = Buffer.from(signature, 'base64url');
      if (extra || expected.length !== given.length || !timingSafeEqual(expected, given)) {
        throw new Error();
      }
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString());
      if (
        parsed.binding !== binding ||
        parsed.expiresAt < Date.now() ||
        !Number.isFinite(Date.parse(parsed.beforeTime))
      ) {
        throw new Error();
      }
      beforeId = id(parsed.beforeId);
      beforeTime = parsed.beforeTime;
    } catch {
      throw new WorkflowError('INVALID_CURSOR');
    }
  }
  return scoped(
    tenant,
    async (client) => {
      const result = await listWorkflowActivity(client, tenant, {
        ...selected,
        limit,
        beforeTime,
        beforeId,
        requestId,
      });
      let nextCursor: string | null = null;
      if (result.nextCursor) {
        const payload = Buffer.from(
          JSON.stringify({ ...result.nextCursor, binding, expiresAt: Date.now() + 24 * 3600000 }),
        ).toString('base64url');
        nextCursor =
          payload +
          '.' +
          createHmac('sha256', activityCursorSecret).update(payload).digest('base64url');
      }
      return { ...result, nextCursor };
    },
    requestId,
  );
}

export async function operation(tenant: TenantContext, operationId: string, requestId: string) {
  return scoped(
    tenant,
    async (client) => {
      const op = await row(client, 'workflow_operations', tenant, id(operationId), false);
      const runs = await client.query(
        'SELECT id,job_type,job_version,attempt,state,started_at,finished_at,failure_code FROM job_runs WHERE operation_id=$1 ORDER BY attempt',
        [op.id],
      );
      await recordWorkflowAudit(client, tenant, {
        action: 'operations.read',
        entityType: 'operation',
        entityId: op.id,
        requestId,
      });
      return { ...concurrency(op), runs: runs.rows.map(camel) };
    },
    requestId,
  );
}
