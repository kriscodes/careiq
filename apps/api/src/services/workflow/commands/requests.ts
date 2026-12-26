import { WorkflowError, body, checkRevision, id, text } from '../../../workflow/policy.js';
import { row } from '../../../workflow/transaction.js';
import { commandResult, update } from '../records.js';
import {
  closeRequest,
  createRequest,
  deliveryReceipt,
  issueGrant,
  localDelivery,
  revokeAccess,
} from '../requests.js';
import type { CommandHandlers, WorkflowCommand } from './types.js';

async function createDocumentRequest({ client, tenant, target, input }: WorkflowCommand) {
  return createRequest(
    client,
    tenant,
    target,
    body(input, [
      'patientId',
      'appointmentId',
      'purpose',
      'items',
      'recipient',
      'dueAt',
      'expiresAt',
      'assigneeUserId',
      'delivery',
      'reasonCode',
    ]),
  );
}

async function cancelRequest({ client, tenant, target, input, context }: WorkflowCommand) {
  const p = body(input, ['reasonCode']);
  const request = await row(client, 'document_requests', tenant, id(target));
  checkRevision(request, context.expectedRevision);
  text(p.reasonCode, 'reasonCode', 80);
  if (request.state !== 'open') {
    throw new WorkflowError('REQUEST_TERMINAL', 409);
  }
  await closeRequest(client, tenant, request, 'cancelled');
  return commandResult(request.id, 'cancelled');
}

async function remindOrReissueRequest({
  client,
  tenant,
  action,
  target,
  input,
  context,
}: WorkflowCommand) {
  const p = body(input, ['reasonCode']);
  const request = await row(client, 'document_requests', tenant, id(target));
  checkRevision(request, context.expectedRevision);
  if (request.state !== 'open' || new Date(request.expires_at) <= new Date()) {
    throw new WorkflowError('REQUEST_TERMINAL', 409);
  }
  if (action.endsWith('reminders')) {
    const recent = await client.query(
      "SELECT id FROM delivery_attempts WHERE request_id=$1 AND purpose='reminder' AND created_at>now()-interval '1 hour'",
      [request.id],
    );
    if (recent.rowCount) {
      throw new WorkflowError('REMINDER_COOLDOWN', 429);
    }
    const attempt = await localDelivery(client, tenant, request, 'reminder');
    return commandResult(request.id, 'open', deliveryReceipt(attempt));
  }
  text(p.reasonCode, 'reasonCode', 80);
  await revokeAccess(client, request.id);
  const next = await update(client, 'document_requests', tenant, request.id, {
    delivery_generation: Number(request.delivery_generation ?? 1) + 1,
  });
  const link = await issueGrant(client, tenant, next);
  const attempt = await localDelivery(client, tenant, next, 'reissue');
  return commandResult(request.id, 'open', {
    localReviewPath: link,
    ...deliveryReceipt(attempt),
  });
}

export const requestCommands: CommandHandlers = {
  'requests.create': createDocumentRequest,
  'requests.cancellation': cancelRequest,
  'requests.reminders': remindOrReissueRequest,
  'requests.reissue': remindOrReissueRequest,
};
