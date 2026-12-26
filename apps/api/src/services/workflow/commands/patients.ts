import { WorkflowError, body, checkRevision, id, isoDate, text } from '../../../workflow/policy.js';
import { row } from '../../../workflow/transaction.js';
import { commandResult, currentIsoTime, insert, update, validatedEmail } from '../records.js';
import type { CommandHandlers, WorkflowCommand } from './types.js';

async function savePatient({ client, tenant, action, target, input, context }: WorkflowCommand) {
  const p = body(
    input,
    action === 'patients.create'
      ? ['firstName', 'lastName', 'preferredName', 'email', 'phone', 'dateOfBirth']
      : ['firstName', 'lastName', 'preferredName', 'email', 'phone', 'dateOfBirth', 'archived'],
  );
  const existing = action.endsWith('update')
    ? await row(client, 'patients', tenant, id(target))
    : null;
  if (existing) {
    checkRevision(existing, context.expectedRevision);
  }
  const values: Record<string, unknown> = {};
  for (const [key, column, max] of [
    ['firstName', 'first_name', 100],
    ['lastName', 'last_name', 100],
    ['preferredName', 'preferred_name', 100],
    ['phone', 'phone', 40],
  ] as const) {
    if (p[key] !== undefined || (!existing && ['firstName', 'lastName'].includes(key))) {
      values[column] = text(p[key], key, max, !['firstName', 'lastName'].includes(key));
    }
  }
  if (p.email !== undefined) {
    values.email = validatedEmail(p.email);
  }
  if (p.dateOfBirth !== undefined) {
    values.date_of_birth = p.dateOfBirth ? isoDate(p.dateOfBirth) : null;
  }
  if (p.archived !== undefined) {
    if (typeof p.archived !== 'boolean') {
      throw new WorkflowError('INVALID_ARCHIVE_FLAG', 422);
    }
    values.archived_at = p.archived ? currentIsoTime() : null;
  }
  const patient = existing
    ? await update(client, 'patients', tenant, existing.id, values)
    : await insert(client, 'patients', tenant, values);
  return commandResult(patient.id, undefined, { revision: Number(patient.revision) });
}

export const patientCommands: CommandHandlers = {
  'patients.create': savePatient,
  'patients.update': savePatient,
};
