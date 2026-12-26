import { WorkflowError, body, checkRevision, id, text } from '../../../workflow/policy.js';
import { row } from '../../../workflow/transaction.js';
import { commandResult, currentIsoTime, tenantScope, update } from '../records.js';
import type { CommandHandlers, WorkflowCommand } from './types.js';

async function changeWorkItem({ client, tenant, action, target, input, context }: WorkflowCommand) {
  const p = body(input, ['assigneeUserId', 'reasonCode']);
  const work = await row(client, 'work_items', tenant, id(target));
  checkRevision(work, context.expectedRevision);
  if (!['open', 'in_progress'].includes(work.state)) {
    throw new WorkflowError('WORK_ITEM_TERMINAL', 409);
  }
  if (action.endsWith('assignment')) {
    const actor = text(p.assigneeUserId, 'assigneeUserId', 128, true);
    if (actor) {
      const member = await client.query(
        "SELECT m.user_id FROM practice_member_access m JOIN location_assignments a ON a.practice_id=m.practice_id AND a.user_id=m.user_id WHERE m.practice_id=$1 AND a.location_id=$2 AND m.user_id=$3 AND m.status='active' AND a.active FOR SHARE",
        [...tenantScope(tenant), actor],
      );
      if (!member.rowCount) {
        throw new WorkflowError('INVALID_ASSIGNEE', 422);
      }
    }
    await update(client, 'work_items', tenant, work.id, { assignee_user_id: actor });
  } else {
    if (work.requirement_id && ['collect', 'review', 'replace'].includes(work.kind)) {
      throw new WorkflowError('WORK_REQUIRES_DOMAIN_COMPLETION', 409);
    }
    await update(client, 'work_items', tenant, work.id, {
      state: 'completed',
      completed_at: currentIsoTime(),
      completion_reason_code: text(p.reasonCode, 'reasonCode', 80),
    });
  }
  return commandResult(work.id);
}

export const workItemCommands: CommandHandlers = {
  'work-items.assignment': changeWorkItem,
  'work-items.completion': changeWorkItem,
};
