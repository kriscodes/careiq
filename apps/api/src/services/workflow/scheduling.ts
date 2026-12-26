import type { TenantContext } from '../../middleware/tenant-context.js';
import {
  availabilityInput,
  availableSlots,
  providerSlotChecks,
} from '../../workflow/availability.js';
import { WorkflowError, concurrency, id } from '../../workflow/policy.js';
import { type QueryClient, row, scoped } from '../../workflow/transaction.js';
import { recordWorkflowAudit } from '../workflow-audit.js';
import { tenantScope } from './records.js';

export async function verifyAvailability(
  client: QueryClient,
  tenant: TenantContext,
  providerId: string,
  start: Date,
  end: Date,
  excludeId?: string,
) {
  const provider = await row(client, 'providers', tenant, providerId, true, true);
  if (provider.status !== 'active') {
    throw new WorkflowError('PROVIDER_UNAVAILABLE', 409);
  }
  const assignment = await client.query(
    'SELECT id FROM provider_locations WHERE practice_id=$1 AND location_id=$2 AND provider_id=$3 AND active FOR SHARE',
    [...tenantScope(tenant), providerId],
  );
  if (!assignment.rowCount) {
    throw new WorkflowError('PROVIDER_UNAVAILABLE', 409);
  }
  const checks = (
    await client.query(
      `WITH candidates AS (SELECT $5::timestamptz AS starts_at,$6::timestamptz AS ends_at) ${providerSlotChecks}`,
      [...tenantScope(tenant), providerId, excludeId ?? null, start, end],
    )
  ).rows[0];
  if (!checks || checks.blocked) {
    throw new WorkflowError('PROVIDER_UNAVAILABLE', 409);
  }
  if (!checks.configured) {
    throw new WorkflowError('OUTSIDE_PROVIDER_AVAILABILITY', 409);
  }
  if (checks.conflict) {
    throw new WorkflowError('APPOINTMENT_CONFLICT', 409);
  }
}

export async function availability(tenant: TenantContext, input: unknown, requestId: string) {
  const query = availabilityInput(input);
  return scoped(
    tenant,
    async (client) => {
      const provider = await row(client, 'providers', tenant, query.providerId, false, true);
      const assignment = (
        await client.query(
          'SELECT id FROM provider_locations WHERE practice_id=$1 AND location_id=$2 AND provider_id=$3 AND active',
          [...tenantScope(tenant), query.providerId],
        )
      ).rows[0];
      if (provider.status !== 'active' || !assignment) {
        throw new WorkflowError('PROVIDER_UNAVAILABLE', 409);
      }
      if (query.excludeAppointmentId) {
        await row(client, 'appointments', tenant, query.excludeAppointmentId, false);
      }
      const location = (
        await client.query(
          'SELECT time_zone FROM locations WHERE practice_id=$1 AND id=$2',
          tenantScope(tenant),
        )
      ).rows[0];
      const slots = await availableSlots(client, tenant, query);
      await recordWorkflowAudit(client, tenant, {
        action: 'appointments.availability.read',
        entityType: 'provider',
        entityId: query.providerId,
        requestId,
        metadata: { count: slots.length },
      });
      return { ...query, timeZone: location.time_zone, slots };
    },
    requestId,
    true,
  );
}

export async function providerAvailability(
  tenant: TenantContext,
  providerId: string,
  requestId: string,
) {
  return scoped(
    tenant,
    async (client) => {
      const provider = await row(client, 'providers', tenant, id(providerId), false, true);
      const assignment = (
        await client.query(
          'SELECT * FROM provider_locations WHERE practice_id=$1 AND location_id=$2 AND provider_id=$3',
          [...tenantScope(tenant), provider.id],
        )
      ).rows[0];
      const rules = (
        await client.query(
          'SELECT * FROM provider_availability_rules WHERE practice_id=$1 AND location_id=$2 AND provider_id=$3 AND active ORDER BY iso_weekday,starts_at_local',
          [...tenantScope(tenant), provider.id],
        )
      ).rows;
      const exceptions = (
        await client.query(
          'SELECT * FROM provider_availability_exceptions WHERE practice_id=$1 AND location_id=$2 AND provider_id=$3 AND active ORDER BY starts_at',
          [...tenantScope(tenant), provider.id],
        )
      ).rows;
      await recordWorkflowAudit(client, tenant, {
        action: 'providers.availability.read',
        entityType: 'provider',
        entityId: provider.id,
        requestId,
      });
      return {
        provider: concurrency(provider),
        assignment: assignment ? concurrency(assignment) : null,
        rules: rules.map(concurrency),
        exceptions: exceptions.map(concurrency),
      };
    },
    requestId,
  );
}

export async function locationDate(tenant: TenantContext) {
  return scoped(tenant, async (client) => {
    const zone = (
      await client.query(
        'SELECT time_zone FROM locations WHERE practice_id=$1 AND id=$2',
        tenantScope(tenant),
      )
    ).rows[0]?.time_zone;
    if (!zone) {
      throw new WorkflowError('RESOURCE_NOT_FOUND', 404);
    }
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  });
}
