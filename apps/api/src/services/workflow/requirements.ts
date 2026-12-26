import type { TenantContext } from '../../middleware/tenant-context.js';
import { WorkflowError } from '../../workflow/policy.js';
import { type QueryClient, row } from '../../workflow/transaction.js';
import { insert, tenantScope, update } from './records.js';

export async function workForRequirement(
  client: QueryClient,
  tenant: TenantContext,
  r: any,
  kind = 'collect',
) {
  return (
    await client.query(
      "INSERT INTO work_items(practice_id,location_id,patient_id,appointment_id,requirement_id,kind,due_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(practice_id,location_id,requirement_id,kind) WHERE requirement_id IS NOT NULL AND state IN ('open','in_progress') DO UPDATE SET due_at=EXCLUDED.due_at,revision=work_items.revision+1,updated_at=now() RETURNING *",
      [tenant.practiceId, tenant.locationId, r.patient_id, r.appointment_id, r.id, kind, r.due_at],
    )
  ).rows[0];
}

export async function reconcile(
  client: QueryClient,
  tenant: TenantContext,
  a: any,
  adoptRules = false,
) {
  const rules = (
    await client.query(
      'SELECT DISTINCT ON(r.document_type_id) r.*,rs.version AS rule_set_version,dt.name AS label FROM requirement_rules r JOIN requirement_rule_sets rs ON rs.id=r.rule_set_id JOIN document_types dt ON dt.id=r.document_type_id WHERE r.practice_id=$1 AND rs.active AND rs.published_at IS NOT NULL AND (r.location_id IS NULL OR r.location_id=$2) AND (r.visit_type_id IS NULL OR r.visit_type_id=$3) ORDER BY r.document_type_id,(r.location_id IS NOT NULL) DESC,(r.visit_type_id IS NOT NULL) DESC',
      [tenant.practiceId, tenant.locationId, a.visit_type_id],
    )
  ).rows;
  const current = (
    await client.query(
      "SELECT * FROM visit_requirements WHERE practice_id=$1 AND location_id=$2 AND appointment_id=$3 AND lifecycle_state<>'retired' FOR UPDATE",
      [...tenantScope(tenant), a.id],
    )
  ).rows;
  if (adoptRules) {
    for (const r of current) {
      if (!rules.some((rule) => rule.document_type_id === r.document_type_id)) {
        await update(client, 'visit_requirements', tenant, r.id, { lifecycle_state: 'retired' });
        await client.query(
          "UPDATE requirement_evidence SET revoked_at=now(),revocation_reason_code='requirement_retired',revision=revision+1 WHERE requirement_id=$1 AND revoked_at IS NULL",
          [r.id],
        );
        await client.query(
          "UPDATE work_items SET state='cancelled',completion_reason_code='requirement_retired',completed_at=now(),revision=revision+1 WHERE requirement_id=$1 AND state IN ('open','in_progress')",
          [r.id],
        );
      }
    }
  }
  for (const rule of rules) {
    let requirement = current.find((r) => r.document_type_id === rule.document_type_id);
    const values = {
      due_at: new Date(new Date(a.scheduled_at).getTime() + rule.due_offset_minutes * 60000),
    };
    if (!requirement) {
      requirement = await insert(client, 'visit_requirements', tenant, {
        patient_id: a.patient_id,
        appointment_id: a.id,
        document_type_id: rule.document_type_id,
        source_rule_id: rule.id,
        rule_set_version: rule.rule_set_version,
        label_snapshot: rule.label,
        required: rule.required,
        review_required: rule.review_required,
        signature_required: rule.signature_required,
        reuse_policy: rule.reuse_policy,
        maximum_age_days: rule.maximum_age_days,
        required_template_version_id: rule.required_template_version_id,
        ...values,
      });
    } else if (adoptRules) {
      requirement = await update(client, 'visit_requirements', tenant, requirement.id, {
        ...values,
        source_rule_id: rule.id,
        rule_set_version: rule.rule_set_version,
        required: rule.required,
        review_required: rule.review_required,
        signature_required: rule.signature_required,
        reuse_policy: rule.reuse_policy,
        maximum_age_days: rule.maximum_age_days,
        required_template_version_id: rule.required_template_version_id,
      });
      await client.query(
        "UPDATE requirement_evidence SET revoked_at=now(),revocation_reason_code='rules_reconciled',revision=revision+1 WHERE requirement_id=$1 AND revoked_at IS NULL",
        [requirement.id],
      );
    }
    if (requirement.lifecycle_state === 'active' && requirement.required) {
      await workForRequirement(client, tenant, requirement);
    }
  }
  return rules.length;
}

export async function linkEvidence(
  client: QueryClient,
  tenant: TenantContext,
  r: any,
  versionId: string,
  reviewId?: string,
) {
  if (r.lifecycle_state !== 'active') {
    throw new WorkflowError('REQUIREMENT_NOT_ACTIVE', 409);
  }
  const v = await row(client, 'document_versions', tenant, versionId);
  const d = await row(client, 'documents', tenant, v.document_id);
  const f = await row(client, 'file_objects', tenant, v.file_object_id);
  if (v.patient_id !== r.patient_id || d.document_type_id !== r.document_type_id) {
    throw new WorkflowError('EVIDENCE_SCOPE_MISMATCH', 422);
  }
  if (d.archived_at || f.status !== 'available') {
    throw new WorkflowError('DOCUMENT_UNAVAILABLE', 409);
  }
  const review = (
    await client.query(
      'SELECT r.* FROM document_reviews r WHERE document_version_id=$1 AND NOT EXISTS(SELECT 1 FROM document_reviews n WHERE n.supersedes_review_id=r.id)',
      [v.id],
    )
  ).rows[0];
  if (
    r.review_required &&
    (!review || review.decision !== 'accepted' || (reviewId && reviewId !== review.id))
  ) {
    throw new WorkflowError('REVIEW_REQUIRED', 409);
  }
  if (r.signature_required) {
    const packet = await client.query(
      "SELECT id FROM signature_packets WHERE output_version_id=$1 AND state='completed'",
      [v.id],
    );
    if (!packet.rowCount) {
      throw new WorkflowError('SIGNATURE_REQUIRED', 409);
    }
  }
  if (r.required_template_version_id && r.required_template_version_id !== v.template_version_id) {
    throw new WorkflowError('TEMPLATE_VERSION_MISMATCH', 409);
  }
  const a = await row(client, 'appointments', tenant, r.appointment_id, false);
  if (
    r.maximum_age_days &&
    new Date(v.completed_at ?? f.uploaded_at ?? v.received_at).getTime() <
      new Date(a.scheduled_at).getTime() - r.maximum_age_days * 86400000
  ) {
    throw new WorkflowError('DOCUMENT_EXPIRED', 409);
  }
  if (r.reuse_policy !== 'same_patient') {
    const other = await client.query(
      'SELECT e.id FROM requirement_evidence e JOIN visit_requirements r ON r.id=e.requirement_id WHERE e.document_version_id=$1 AND r.appointment_id<>$2',
      [v.id, r.appointment_id],
    );
    if (other.rowCount) {
      throw new WorkflowError('DOCUMENT_REUSE_FORBIDDEN', 409);
    }
  }
  await client.query(
    "UPDATE requirement_evidence SET revoked_at=now(),revocation_reason_code='evidence_reselected',revision=revision+1 WHERE requirement_id=$1 AND revoked_at IS NULL",
    [r.id],
  );
  await insert(client, 'requirement_evidence', tenant, {
    patient_id: r.patient_id,
    requirement_id: r.id,
    document_version_id: v.id,
    accepted_review_id: r.review_required ? review.id : null,
    linked_by_actor_id: tenant.userId,
  });
  await update(client, 'visit_requirements', tenant, r.id, {});
  await client.query(
    "UPDATE work_items SET state='completed',completed_at=now(),completion_reason_code='evidence_accepted',revision=revision+1 WHERE requirement_id=$1 AND state IN ('open','in_progress')",
    [r.id],
  );
}
