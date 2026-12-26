import { WorkflowError, body, id, text } from '../../../workflow/policy.js';
import { row } from '../../../workflow/transaction.js';
import { commandResult, currentIsoTime, insert, update } from '../records.js';
import type { CommandHandlers, WorkflowCommand } from './types.js';

async function createCatalogType({ client, tenant, action, input }: WorkflowCommand) {
  const p = body(input, ['code', 'name', 'defaultDurationMinutes']);
  const code = text(p.code, 'code', 64)!;
  if (!/^[a-z][a-z0-9_]*$/.test(code)) {
    throw new WorkflowError('INVALID_CODE', 422);
  }
  const values: Record<string, unknown> = { code, name: text(p.name, 'name', 120) };
  if (action.startsWith('visit-types')) {
    if (
      !Number.isInteger(p.defaultDurationMinutes) ||
      Number(p.defaultDurationMinutes) < 1 ||
      Number(p.defaultDurationMinutes) > 1440
    ) {
      throw new WorkflowError('INVALID_DURATION', 422);
    }
    values.default_duration_minutes = p.defaultDurationMinutes;
  }
  const result = await insert(
    client,
    action.startsWith('visit-types') ? 'visit_types' : 'document_types',
    tenant,
    values,
    true,
  );
  return commandResult(result.id);
}

async function publishRules({ client, tenant, input }: WorkflowCommand) {
  const p = body(input, ['title', 'rules']);
  if (!Array.isArray(p.rules) || p.rules.length > 100) {
    throw new WorkflowError('INVALID_RULES', 422);
  }
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    tenant.practiceId + ':rules',
  ]);
  const version = Number(
    (
      await client.query(
        'SELECT coalesce(max(version),0)+1 AS next FROM requirement_rule_sets WHERE practice_id=$1',
        [tenant.practiceId],
      )
    ).rows[0].next,
  );
  const set = await insert(
    client,
    'requirement_rule_sets',
    tenant,
    { version, title: text(p.title, 'title', 120) },
    true,
  );
  for (const raw of p.rules) {
    const r = body(raw, [
      'documentTypeId',
      'visitTypeId',
      'locationId',
      'required',
      'reviewRequired',
      'signatureRequired',
      'reusePolicy',
      'maximumAgeDays',
      'dueOffsetMinutes',
      'requiredTemplateVersionId',
    ]);
    for (const flag of ['required', 'reviewRequired', 'signatureRequired']) {
      if (r[flag] !== undefined && typeof r[flag] !== 'boolean') {
        throw new WorkflowError('INVALID_RULE_FLAG', 422);
      }
    }
    await row(client, 'document_types', tenant, id(r.documentTypeId), false, true);
    if (r.visitTypeId) {
      await row(client, 'visit_types', tenant, id(r.visitTypeId), false, true);
    }
    if (r.locationId && r.locationId !== tenant.locationId) {
      throw new WorkflowError('LOCATION_SCOPE_MISMATCH', 422);
    }
    if (!['none', 'same_patient', 'same_appointment'].includes(String(r.reusePolicy ?? 'none'))) {
      throw new WorkflowError('INVALID_REUSE_POLICY', 422);
    }
    if (
      r.maximumAgeDays !== undefined &&
      r.maximumAgeDays !== null &&
      (!Number.isInteger(r.maximumAgeDays) ||
        Number(r.maximumAgeDays) < 1 ||
        Number(r.maximumAgeDays) > 36500)
    ) {
      throw new WorkflowError('INVALID_AGE_POLICY', 422);
    }
    if (
      r.dueOffsetMinutes !== undefined &&
      (!Number.isInteger(r.dueOffsetMinutes) || Math.abs(Number(r.dueOffsetMinutes)) > 525600)
    ) {
      throw new WorkflowError('INVALID_DUE_OFFSET', 422);
    }
    await insert(
      client,
      'requirement_rules',
      tenant,
      {
        rule_set_id: set.id,
        document_type_id: r.documentTypeId,
        visit_type_id: r.visitTypeId ?? null,
        location_id: r.locationId ?? null,
        required: r.required !== false,
        review_required: r.reviewRequired !== false,
        signature_required: r.signatureRequired === true,
        reuse_policy: r.reusePolicy ?? 'none',
        maximum_age_days: r.maximumAgeDays ?? null,
        due_offset_minutes: r.dueOffsetMinutes ?? 0,
        required_template_version_id: r.requiredTemplateVersionId
          ? id(r.requiredTemplateVersionId)
          : null,
      },
      true,
    );
  }
  await client.query(
    'UPDATE requirement_rule_sets SET active=false,revision=revision+1 WHERE practice_id=$1 AND active',
    [tenant.practiceId],
  );
  await update(
    client,
    'requirement_rule_sets',
    tenant,
    set.id,
    { active: true, published_at: currentIsoTime(), published_by_actor_id: tenant.userId },
    true,
  );
  return commandResult(set.id, 'published', { version });
}

export const configurationCommands: CommandHandlers = {
  'visit-types.create': createCatalogType,
  'document-types.create': createCatalogType,
  'rules.publication': publishRules,
};
