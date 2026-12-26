import type { TenantContext } from '../../middleware/tenant-context.js';
import { WorkflowError, text } from '../../workflow/policy.js';
import type { QueryClient } from '../../workflow/transaction.js';

export const tenantScope = (tenant: TenantContext) => [tenant.practiceId, tenant.locationId];

export const currentIsoTime = () => new Date().toISOString();

type PatientDisplayRecord = {
  preferred_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
};

export const patientDisplayName = (patient: PatientDisplayRecord) =>
  patient.preferred_name || [patient.first_name, patient.last_name].filter(Boolean).join(' ');

export const commandResult = (
  id: string,
  state?: string,
  extra: Record<string, unknown> = {},
): Record<string, any> & {
  id: string;
  state?: string;
} => ({ id, ...(state ? { state } : {}), ...extra });

export const validatedEmail = (value: unknown) => {
  const email = text(value, 'email', 254, true);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new WorkflowError('INVALID_EMAIL', 422);
  }
  return email;
};

export async function insert(
  client: QueryClient,
  table: string,
  tenant: TenantContext,
  values: Record<string, unknown>,
  practiceOnly = false,
) {
  const data = {
    practice_id: tenant.practiceId,
    ...(practiceOnly ? {} : { location_id: tenant.locationId }),
    ...values,
  };
  const keys = Object.keys(data);
  return (
    await client.query(
      `INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`,
      Object.values(data),
    )
  ).rows[0];
}

export async function update(
  client: QueryClient,
  table: string,
  tenant: TenantContext,
  entityId: string,
  values: Record<string, unknown>,
  practiceOnly = false,
) {
  const keys = Object.keys(values);
  return (
    await client.query(
      `UPDATE ${table} SET ${keys.length ? keys.map((k, i) => `${k}=$${i + 1}`).join(',') + ',' : ''}revision=revision+1,updated_at=now() WHERE id=$${keys.length + 1} AND practice_id=$${keys.length + 2} ${practiceOnly ? '' : `AND location_id=$${keys.length + 3}`} RETURNING *`,
      [
        ...Object.values(values),
        entityId,
        tenant.practiceId,
        ...(practiceOnly ? [] : [tenant.locationId]),
      ],
    )
  ).rows[0];
}
