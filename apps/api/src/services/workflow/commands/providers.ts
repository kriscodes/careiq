import {
  WorkflowError,
  body,
  checkRevision,
  id,
  instant,
  isoDate,
  text,
} from '../../../workflow/policy.js';
import { row } from '../../../workflow/transaction.js';
import { commandResult, insert, tenantScope, update } from '../records.js';
import type { CommandHandlers, WorkflowCommand } from './types.js';

async function saveProvider({ client, tenant, action, target, input, context }: WorkflowCommand) {
  const p = body(input, ['displayName', 'status']);
  const existing = action.endsWith('update')
    ? await row(client, 'providers', tenant, id(target), true, true)
    : null;
  if (existing) {
    checkRevision(existing, context.expectedRevision);
  }
  const values: Record<string, unknown> = {
    display_name: text(p.displayName ?? existing?.display_name, 'displayName', 120),
  };
  if (p.status !== undefined) {
    if (!['active', 'inactive'].includes(String(p.status))) {
      throw new WorkflowError('INVALID_STATUS', 422);
    }
    values.status = p.status;
  }
  const provider = existing
    ? await update(client, 'providers', tenant, existing.id, values, true)
    : await insert(client, 'providers', tenant, values, true);
  if (!existing) {
    await insert(client, 'provider_locations', tenant, { provider_id: provider.id });
  }
  return commandResult(provider.id, provider.status, { revision: Number(provider.revision) });
}

async function setProviderAvailability({
  client,
  tenant,
  target,
  input,
  context,
}: WorkflowCommand) {
  const p = body(input, ['rules', 'exceptions']);
  const provider = await row(client, 'providers', tenant, id(target), true, true);
  checkRevision(provider, context.expectedRevision);
  if (
    !Array.isArray(p.rules) ||
    p.rules.length > 28 ||
    (p.exceptions !== undefined && (!Array.isArray(p.exceptions) || p.exceptions.length > 100))
  ) {
    throw new WorkflowError('INVALID_AVAILABILITY', 422);
  }
  await client.query(
    'UPDATE provider_availability_rules SET active=false,revision=revision+1 WHERE practice_id=$1 AND location_id=$2 AND provider_id=$3 AND active',
    [...tenantScope(tenant), target],
  );
  await client.query(
    'UPDATE provider_availability_exceptions SET active=false,revision=revision+1 WHERE practice_id=$1 AND location_id=$2 AND provider_id=$3 AND active',
    [...tenantScope(tenant), target],
  );
  for (const raw of p.rules) {
    const r = body(raw, [
      'isoWeekday',
      'startsAtLocal',
      'endsAtLocal',
      'effectiveFrom',
      'effectiveUntil',
    ]);
    if (
      !Number.isInteger(r.isoWeekday) ||
      Number(r.isoWeekday) < 1 ||
      Number(r.isoWeekday) > 7 ||
      !/^\d{2}:\d{2}$/.test(String(r.startsAtLocal)) ||
      !/^\d{2}:\d{2}$/.test(String(r.endsAtLocal)) ||
      String(r.startsAtLocal) >= String(r.endsAtLocal)
    ) {
      throw new WorkflowError('INVALID_AVAILABILITY', 422);
    }
    await insert(client, 'provider_availability_rules', tenant, {
      provider_id: target,
      iso_weekday: r.isoWeekday,
      starts_at_local: r.startsAtLocal,
      ends_at_local: r.endsAtLocal,
      effective_from: isoDate(r.effectiveFrom),
      effective_until: r.effectiveUntil ? isoDate(r.effectiveUntil) : null,
    });
  }
  for (const raw of (p.exceptions as unknown[]) ?? []) {
    const e = body(raw, ['startsAt', 'endsAt', 'kind', 'reasonCode']);
    const start = instant(e.startsAt, 'startsAt'),
      end = instant(e.endsAt, 'endsAt');
    if (end <= start || !['available', 'unavailable'].includes(String(e.kind))) {
      throw new WorkflowError('INVALID_AVAILABILITY', 422);
    }
    await insert(client, 'provider_availability_exceptions', tenant, {
      provider_id: target,
      starts_at: start,
      ends_at: end,
      kind: e.kind,
      reason_code: text(e.reasonCode, 'reasonCode', 80, true),
    });
  }
  await update(client, 'providers', tenant, target, {}, true);
  return commandResult(target, 'active');
}

async function assignProvider({ client, tenant, target, input, context }: WorkflowCommand) {
  const p = body(input, ['active']);
  const provider = await row(client, 'providers', tenant, id(target), true, true);
  checkRevision(provider, context.expectedRevision);
  if (typeof p.active !== 'boolean') {
    throw new WorkflowError('INVALID_ASSIGNMENT', 422);
  }
  await client.query(
    'INSERT INTO provider_locations(practice_id,location_id,provider_id,active) VALUES($1,$2,$3,$4) ON CONFLICT(practice_id,provider_id,location_id) DO UPDATE SET active=EXCLUDED.active,revision=provider_locations.revision+1,updated_at=now()',
    [...tenantScope(tenant), target, p.active],
  );
  await update(client, 'providers', tenant, target, {}, true);
  return commandResult(target, p.active ? 'active' : 'inactive');
}

export const providerCommands: CommandHandlers = {
  'providers.create': saveProvider,
  'providers.update': saveProvider,
  'providers.availability': setProviderAvailability,
  'providers.assignment': assignProvider,
};
