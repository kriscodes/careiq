import type { TenantContext } from '../../middleware/tenant-context.js';
import { WorkflowError, concurrency, id } from '../../workflow/policy.js';
import { row, scoped } from '../../workflow/transaction.js';
import { recordWorkflowAudit } from '../workflow-audit.js';

export async function editState(
  tenant: TenantContext,
  resource: string,
  entityId: string,
  requestId: string,
) {
  return scoped(
    tenant,
    async (client) => {
      const tables: Record<
        string,
        {
          table: string;
          fields: string[];
          practice?: boolean;
        }
      > = {
        patients: {
          table: 'patients',
          fields: [
            'id',
            'first_name',
            'last_name',
            'preferred_name',
            'email',
            'phone',
            'date_of_birth',
            'archived_at',
            'revision',
          ],
        },
        appointments: {
          table: 'appointments',
          fields: [
            'id',
            'patient_id',
            'provider_id',
            'scheduled_at',
            'ends_at',
            'visit_type_id',
            'reason',
            'status',
            'revision',
          ],
        },
        documents: {
          table: 'documents',
          fields: [
            'id',
            'title',
            'document_type_id',
            'current_version_id',
            'archived_at',
            'revision',
          ],
        },
        templates: {
          table: 'document_templates',
          practice: true,
          fields: ['id', 'title', 'document_type_id', 'active', 'published_version_id', 'revision'],
        },
      };
      const config = tables[resource];
      if (!config) {
        throw new WorkflowError('RESOURCE_NOT_FOUND', 404);
      }
      const record = await row(client, config.table, tenant, id(entityId), false, config.practice);
      const data = Object.fromEntries(config.fields.map((field) => [field, record[field]]));
      await recordWorkflowAudit(client, tenant, {
        action: resource + '.edit_state.read',
        entityType: resource,
        entityId: record.id,
        requestId,
        resources: record.patient_id
          ? [{ resourceType: resource, resourceId: record.id, patientId: record.patient_id }]
          : resource === 'patients'
            ? [{ resourceType: 'patient', resourceId: record.id, patientId: record.id }]
            : [],
      });
      return concurrency(data);
    },
    requestId,
  );
}
