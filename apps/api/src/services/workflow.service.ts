import type { TenantContext } from '../middleware/tenant-context.js';
import { type FormSchema, authoringFromVersion, validateFormAnswers } from '../workflow/forms.js';
import {
  WorkflowError,
  assertTransition,
  body,
  checkRevision,
  id,
  instant,
  isoDate,
  text,
} from '../workflow/policy.js';
import { type CommandContext, command, row } from '../workflow/transaction.js';
import { recordWorkflowAudit } from './workflow-audit.js';
import {
  commandResult,
  currentIsoTime,
  insert,
  tenantScope,
  update,
  validatedEmail,
} from './workflow/records.js';
import {
  closeRequest,
  createRequest,
  deliveryReceipt,
  issueGrant,
  localDelivery,
  revokeAccess,
} from './workflow/requests.js';
import { linkEvidence, reconcile, workForRequirement } from './workflow/requirements.js';
import { verifyAvailability } from './workflow/scheduling.js';
import { authoringWithTitle, checkFormPublication, freezePrepared } from './workflow/templates.js';
import { completeUpload, reserveUpload } from './workflow/uploads.js';

export async function execute(
  tenant: TenantContext,
  action: string,
  target: string,
  input: unknown,
  context: CommandContext,
) {
  if (action === 'form-changes.decisions') {
    return (await import('./form-changes.service.js')).decideFormChange(
      tenant,
      target,
      input,
      context,
    );
  }
  if (action.startsWith('paperwork.')) {
    return (await import('./patient-paperwork.service.js')).executePaperwork(
      tenant,
      action,
      target,
      input,
      context,
    );
  }
  return command(tenant, action, target, input, context, async (client) => {
    const b = (allowed: string[]) => body(input, allowed);
    if (action === 'patients.create' || action === 'patients.update') {
      const p = b(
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
    if (action === 'appointments.create' || action === 'appointments.update') {
      const p = b(['patientId', 'providerId', 'scheduledAt', 'endsAt', 'visitTypeId', 'reason']);
      const existing = action.endsWith('update')
        ? await row(client, 'appointments', tenant, id(target))
        : null;
      if (existing) {
        checkRevision(existing, context.expectedRevision);
        if (['completed', 'cancelled', 'no_show'].includes(existing.status)) {
          throw new WorkflowError('APPOINTMENT_TERMINAL', 409);
        }
        if (p.patientId !== undefined && p.patientId !== existing.patient_id) {
          throw new WorkflowError('PATIENT_IMMUTABLE', 422);
        }
      }
      const patientId = existing?.patient_id ?? id(p.patientId, 'patientId');
      const patient = await row(client, 'patients', tenant, patientId, false);
      if (patient.archived_at) {
        throw new WorkflowError('PATIENT_ARCHIVED', 409);
      }
      const providerId = id(p.providerId ?? existing?.provider_id, 'providerId'),
        start = instant(p.scheduledAt ?? existing?.scheduled_at?.toISOString(), 'scheduledAt'),
        end = instant(p.endsAt ?? existing?.ends_at?.toISOString(), 'endsAt');
      if (end <= start || end.getTime() - start.getTime() > 86400000) {
        throw new WorkflowError('INVALID_APPOINTMENT_INTERVAL', 422);
      }
      await verifyAvailability(client, tenant, providerId, start, end, existing?.id);
      const visitTypeId =
        p.visitTypeId === null
          ? null
          : p.visitTypeId !== undefined
            ? id(p.visitTypeId)
            : (existing?.visit_type_id ?? null);
      if (visitTypeId) {
        const visit = await row(client, 'visit_types', tenant, visitTypeId, false, true);
        if (!visit.active) {
          throw new WorkflowError('VISIT_TYPE_INACTIVE', 409);
        }
      }
      const values = {
        provider_id: providerId,
        scheduled_at: start,
        ends_at: end,
        visit_type_id: visitTypeId,
        reason:
          p.reason !== undefined
            ? text(p.reason, 'reason', 1000, true)
            : (existing?.reason ?? null),
      };
      const appointment = existing
        ? await update(client, 'appointments', tenant, existing.id, values)
        : await insert(client, 'appointments', tenant, { patient_id: patientId, ...values });
      if (!existing || existing.visit_type_id !== visitTypeId) {
        await reconcile(client, tenant, appointment, Boolean(existing));
      }
      if (existing && existing.visit_type_id === visitTypeId) {
        await client.query(
          "UPDATE visit_requirements vr SET due_at=$2::timestamptz+((extract(epoch FROM vr.due_at-$3::timestamptz))||' seconds')::interval,revision=revision+1 WHERE appointment_id=$1 AND lifecycle_state<>'retired'",
          [existing.id, start, existing.scheduled_at],
        );
      }
      if (existing) {
        await client.query(
          "UPDATE work_items w SET due_at=r.due_at,revision=w.revision+1,updated_at=now() FROM visit_requirements r WHERE w.requirement_id=r.id AND r.appointment_id=$1 AND w.state IN ('open','in_progress')",
          [existing.id],
        );
      }
      await recordWorkflowAudit(client, tenant, {
        action: action + '.details',
        entityType: 'appointment',
        entityId: appointment.id,
        requestId: context.requestId,
        resources: [
          { resourceType: 'patient', resourceId: patientId, patientId },
          { resourceType: 'appointment', resourceId: appointment.id, patientId },
        ],
        changes: existing
          ? [
              {
                resourceType: 'appointment',
                resourceId: appointment.id,
                fieldPath: 'scheduledAt',
                captureMode: 'value',
                before: existing.scheduled_at,
                after: start,
              },
            ]
          : [],
      });
      return commandResult(appointment.id, appointment.status, {
        revision: Number(appointment.revision),
      });
    }
    if (action === 'appointments.status' || action === 'appointments.cancellation') {
      const p = b(['status', 'reasonCode', 'note']);
      const a = await row(client, 'appointments', tenant, id(target));
      checkRevision(a, context.expectedRevision);
      const next = action.endsWith('cancellation') ? 'cancelled' : p.status;
      assertTransition(a.status, next);
      const values: Record<string, unknown> = { status: next };
      if (next === 'cancelled') {
        values.cancelled_at = currentIsoTime();
        values.cancelled_by_actor_id = tenant.userId;
        values.cancellation_reason_code = text(p.reasonCode, 'reasonCode', 80);
        values.cancellation_note = text(p.note, 'note', 1000, true);
      }
      await update(client, 'appointments', tenant, a.id, values);
      if (['cancelled', 'no_show'].includes(String(next))) {
        await client.query(
          "UPDATE work_items SET state='cancelled',completed_at=now(),completion_reason_code='appointment_closed',revision=revision+1 WHERE appointment_id=$1 AND state IN ('open','in_progress')",
          [a.id],
        );
        const openRequests = (
          await client.query(
            "SELECT * FROM document_requests WHERE appointment_id=$1 AND state='open' FOR UPDATE",
            [a.id],
          )
        ).rows;
        for (const request of openRequests) {
          await closeRequest(client, tenant, request, 'cancelled');
        }
      }
      return commandResult(a.id, String(next), {
        revision: Number(a.revision) + 1,
        notification: { status: 'not_requested' },
      });
    }
    if (action === 'requirements.reconciliation') {
      const p = b(['apply']);
      const a = await row(client, 'appointments', tenant, id(target));
      checkRevision(a, context.expectedRevision);
      if (p.apply !== true) {
        throw new WorkflowError('EXPLICIT_APPLY_REQUIRED', 422);
      }
      const count = await reconcile(client, tenant, a, true);
      await update(client, 'appointments', tenant, a.id, {});
      return commandResult(a.id, undefined, { requirementCount: count });
    }
    if (action === 'requirements.waiver' || action === 'requirements.waiver-revocation') {
      const p = b(['reasonCode']);
      const r = await row(client, 'visit_requirements', tenant, id(target));
      checkRevision(r, context.expectedRevision);
      if (r.lifecycle_state === 'retired') {
        throw new WorkflowError('REQUIREMENT_RETIRED', 409);
      }
      const reason = text(p.reasonCode, 'reasonCode', 80)!;
      const waived = action.endsWith('.waiver');
      if (
        (waived && r.lifecycle_state === 'waived') ||
        (!waived && r.lifecycle_state !== 'waived')
      ) {
        throw new WorkflowError('INVALID_REQUIREMENT_TRANSITION', 409);
      }
      await recordWorkflowAudit(client, tenant, {
        action: waived ? 'requirements.waiver.granted' : 'requirements.waiver.revoked',
        entityType: 'requirement',
        entityId: r.id,
        reasonCode: reason,
        resources: [
          { resourceType: 'patient', resourceId: r.patient_id, patientId: r.patient_id },
          { resourceType: 'appointment', resourceId: r.appointment_id, patientId: r.patient_id },
        ],
        changes: [
          {
            resourceType: 'requirement',
            resourceId: r.id,
            fieldPath: 'waiver',
            captureMode: 'value',
            before: {
              reasonCode: r.waiver_reason_code,
              actor: r.waived_by_actor_id,
              at: r.waived_at,
            },
            after: waived ? { reasonCode: reason, actor: tenant.userId } : null,
          },
        ],
      });
      await update(
        client,
        'visit_requirements',
        tenant,
        r.id,
        waived
          ? {
              lifecycle_state: 'waived',
              waiver_reason_code: reason,
              waived_by_actor_id: tenant.userId,
              waived_at: currentIsoTime(),
            }
          : {
              lifecycle_state: 'active',
              waiver_reason_code: null,
              waived_by_actor_id: null,
              waived_at: null,
            },
      );
      if (waived) {
        await client.query(
          "UPDATE work_items SET state='completed',completion_reason_code='waived',completed_at=now(),revision=revision+1 WHERE requirement_id=$1 AND state IN ('open','in_progress')",
          [r.id],
        );
      } else {
        await workForRequirement(client, tenant, r);
      }
      return commandResult(r.id, waived ? 'waived' : 'active');
    }
    if (action === 'requirements.evidence') {
      const p = b(['documentVersionId']);
      const r = await row(client, 'visit_requirements', tenant, id(target));
      checkRevision(r, context.expectedRevision);
      await linkEvidence(client, tenant, r, id(p.documentVersionId));
      return commandResult(r.id, 'satisfied');
    }
    if (action === 'providers.create' || action === 'providers.update') {
      const p = b(['displayName', 'status']);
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
    if (action === 'providers.availability') {
      const p = b(['rules', 'exceptions']);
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
    if (action === 'providers.assignment') {
      const p = b(['active']);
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
    if (action === 'visit-types.create' || action === 'document-types.create') {
      const p = b(['code', 'name', 'defaultDurationMinutes']);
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
    if (action === 'rules.publication') {
      const p = b(['title', 'rules']);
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
        if (
          !['none', 'same_patient', 'same_appointment'].includes(String(r.reusePolicy ?? 'none'))
        ) {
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
    if (action === 'documents.current-version') {
      const p = b(['documentVersionId', 'reasonCode']);
      const document = await row(client, 'documents', tenant, id(target));
      checkRevision(document, context.expectedRevision);
      if (document.archived_at) {
        throw new WorkflowError('DOCUMENT_ARCHIVED', 409);
      }
      const version = await row(client, 'document_versions', tenant, id(p.documentVersionId));
      if (version.document_id !== document.id || version.patient_id !== document.patient_id) {
        throw new WorkflowError('DOCUMENT_SCOPE_MISMATCH', 422);
      }
      const file = await row(client, 'file_objects', tenant, version.file_object_id);
      if (file.status !== 'available') {
        throw new WorkflowError('DOCUMENT_UNAVAILABLE', 409);
      }
      text(p.reasonCode, 'reasonCode', 80);
      await update(client, 'documents', tenant, document.id, { current_version_id: version.id });
      return commandResult(document.id, 'available', { documentVersionId: version.id });
    }
    if (action === 'documents.archive' || action === 'documents.restore') {
      const p = b(['reasonCode']);
      const d = await row(client, 'documents', tenant, id(target));
      checkRevision(d, context.expectedRevision);
      const archived = action.endsWith('archive');
      if (archived === Boolean(d.archived_at)) {
        throw new WorkflowError('INVALID_DOCUMENT_TRANSITION', 409);
      }
      await update(
        client,
        'documents',
        tenant,
        d.id,
        archived
          ? {
              archived_at: currentIsoTime(),
              archived_by_actor_id: tenant.userId,
              archive_reason_code: text(p.reasonCode, 'reasonCode', 80),
            }
          : { archived_at: null, archived_by_actor_id: null, archive_reason_code: null },
      );
      if (archived) {
        const links = (
          await client.query(
            'SELECT r.* FROM visit_requirements r JOIN requirement_evidence e ON e.requirement_id=r.id JOIN document_versions v ON v.id=e.document_version_id WHERE v.document_id=$1 AND e.revoked_at IS NULL',
            [d.id],
          )
        ).rows;
        await client.query(
          "UPDATE requirement_evidence SET revoked_at=now(),revocation_reason_code='document_archived',revision=revision+1 WHERE document_version_id IN (SELECT id FROM document_versions WHERE document_id=$1) AND revoked_at IS NULL",
          [d.id],
        );
        for (const r of links) {
          await workForRequirement(client, tenant, r);
        }
      }
      return commandResult(d.id, archived ? 'archived' : 'active');
    }
    if (action === 'documents.review') {
      const p = b([
        'decision',
        'requirementIds',
        'expectedDocumentRevision',
        'reasonCode',
        'note',
        'supersedesReviewId',
      ]);
      const v = await row(client, 'document_versions', tenant, id(target));
      const d = await row(client, 'documents', tenant, v.document_id);
      checkRevision(d, Number(p.expectedDocumentRevision));
      if (d.archived_at || d.current_version_id !== v.id) {
        throw new WorkflowError('DOCUMENT_VERSION_NOT_CURRENT', 409);
      }
      const f = await row(client, 'file_objects', tenant, v.file_object_id);
      if (f.status !== 'available') {
        throw new WorkflowError('DOCUMENT_UNAVAILABLE', 409);
      }
      if (!['accepted', 'replacement_required'].includes(String(p.decision))) {
        throw new WorkflowError('INVALID_REVIEW_DECISION', 422);
      }
      const head = (
        await client.query(
          'SELECT r.* FROM document_reviews r WHERE document_version_id=$1 AND NOT EXISTS(SELECT 1 FROM document_reviews successor WHERE successor.supersedes_review_id=r.id) FOR UPDATE',
          [v.id],
        )
      ).rows[0];
      if ((head && p.supersedesReviewId !== head.id) || (!head && p.supersedesReviewId)) {
        throw new WorkflowError('REVIEW_HEAD_CONFLICT', 409);
      }
      const auditId = await recordWorkflowAudit(client, tenant, {
        action: head ? 'documents.review.corrected' : 'documents.review.decided',
        entityType: 'document_version',
        entityId: v.id,
        requestId: context.requestId,
        resources: [
          { resourceType: 'patient', resourceId: v.patient_id, patientId: v.patient_id },
          { resourceType: 'document', resourceId: d.id, patientId: v.patient_id },
          { resourceType: 'document_version', resourceId: v.id, patientId: v.patient_id },
        ],
        metadata: { fromState: head?.decision ?? null, toState: p.decision, sourceHash: f.sha256 },
      });
      const review = await insert(client, 'document_reviews', tenant, {
        patient_id: v.patient_id,
        document_version_id: v.id,
        reviewer_actor_id: tenant.userId,
        decision: p.decision,
        reason_code: text(p.reasonCode, 'reasonCode', 80, p.decision === 'accepted'),
        note: text(p.note, 'note', 1000, true),
        supersedes_review_id: head?.id ?? null,
        audit_event_id: auditId,
      });
      const affected = (
        await client.query(
          'SELECT DISTINCT r.* FROM visit_requirements r JOIN requirement_evidence e ON e.requirement_id=r.id WHERE e.document_version_id=$1 AND e.revoked_at IS NULL',
          [v.id],
        )
      ).rows;
      if (head) {
        await client.query(
          "UPDATE requirement_evidence SET revoked_at=now(),revocation_reason_code='review_corrected',revision=revision+1 WHERE accepted_review_id=$1 AND revoked_at IS NULL",
          [head.id],
        );
      }
      if (p.decision === 'replacement_required') {
        await client.query(
          "UPDATE requirement_evidence SET revoked_at=now(),revocation_reason_code='replacement_required',revision=revision+1 WHERE document_version_id=$1 AND revoked_at IS NULL",
          [v.id],
        );
      }
      for (const r of affected) {
        await workForRequirement(
          client,
          tenant,
          r,
          p.decision === 'replacement_required' ? 'replace' : 'review',
        );
      }
      if (!Array.isArray(p.requirementIds) || p.requirementIds.length > 100) {
        throw new WorkflowError('INVALID_REQUIREMENT_IDS', 422);
      }
      for (const requirementId of p.requirementIds) {
        const r = await row(client, 'visit_requirements', tenant, id(requirementId));
        if (p.decision === 'accepted') {
          await linkEvidence(client, tenant, r, v.id, review.id);
        } else {
          await workForRequirement(client, tenant, r, 'replace');
        }
      }
      await update(client, 'documents', tenant, d.id, {});
      return commandResult(review.id, String(p.decision), {
        documentId: d.id,
        documentVersionId: v.id,
      });
    }
    if (action === 'templates.create' || action === 'templates.update') {
      const p = b(
        action === 'templates.create'
          ? ['documentTypeId', 'title', 'content', 'fieldSchema', 'schemaVersion', 'formSchema']
          : ['documentTypeId', 'title', 'active'],
      );
      const existing = action.endsWith('update')
        ? await row(client, 'document_templates', tenant, id(target), true, true)
        : null;
      if (existing) {
        checkRevision(existing, context.expectedRevision);
      }
      if (p.documentTypeId) {
        await row(client, 'document_types', tenant, id(p.documentTypeId), false, true);
      }
      const values: Record<string, unknown> = {
        title: text(p.title ?? existing?.title, 'title', 240),
      };
      if (p.documentTypeId && existing && p.documentTypeId !== existing.document_type_id) {
        throw new WorkflowError('TEMPLATE_TYPE_IMMUTABLE', 422);
      }
      if (p.documentTypeId) {
        values.document_type_id = p.documentTypeId;
      }
      if (p.active !== undefined) {
        values.active = p.active === true;
      }
      const template = existing
        ? await update(client, 'document_templates', tenant, existing.id, values, true)
        : await insert(client, 'document_templates', tenant, values, true);
      if (!existing) {
        const authoring = authoringWithTitle(
          p.schemaVersion,
          p.fieldSchema ?? [],
          p.formSchema,
          template.title,
        );
        await insert(
          client,
          'template_versions',
          tenant,
          {
            template_id: template.id,
            version_number: 1,
            content: text(p.content ?? 'Complete the requested fields.', 'content', 20000)!,
            schema_version: authoring.schemaVersion,
            field_schema: JSON.stringify(authoring.fieldSchema),
            form_schema: JSON.stringify(authoring.formSchema),
          },
          true,
        );
      }
      return commandResult(template.id, undefined, { revision: Number(template.revision) });
    }
    if (action === 'templates.versions') {
      const p = b(['content', 'fieldSchema', 'schemaVersion', 'formSchema']);
      const template = await row(client, 'document_templates', tenant, id(target), true, true);
      checkRevision(template, context.expectedRevision);
      const next = Number(
        (
          await client.query(
            'SELECT coalesce(max(version_number),0)+1 AS next FROM template_versions WHERE template_id=$1',
            [template.id],
          )
        ).rows[0].next,
      );
      const authoring = authoringWithTitle(
        p.schemaVersion,
        p.fieldSchema,
        p.formSchema,
        template.title,
      );
      const version = await insert(
        client,
        'template_versions',
        tenant,
        {
          template_id: template.id,
          version_number: next,
          content: text(p.content, 'content', 20000),
          schema_version: authoring.schemaVersion,
          field_schema: JSON.stringify(authoring.fieldSchema),
          form_schema: JSON.stringify(authoring.formSchema),
        },
        true,
      );
      await update(client, 'document_templates', tenant, template.id, {}, true);
      return commandResult(template.id, 'draft', { templateVersionId: version.id });
    }
    if (action === 'templates.version-update') {
      const p = b(['content', 'fieldSchema', 'schemaVersion', 'formSchema']);
      const version = await row(client, 'template_versions', tenant, id(target), true, true);
      checkRevision(version, context.expectedRevision);
      if (version.state !== 'draft') {
        throw new WorkflowError('PUBLISHED_VERSION_IMMUTABLE', 409);
      }
      const values: Record<string, unknown> = {};
      if (p.content !== undefined) {
        values.content = text(p.content, 'content', 20000);
      }
      if (Number(version.schema_version) === 2 && p.schemaVersion === 1) {
        throw new WorkflowError('FORM_SCHEMA_DOWNGRADE_DENIED', 422);
      }
      const template = await row(
        client,
        'document_templates',
        tenant,
        version.template_id,
        false,
        true,
      );
      const authoring = authoringWithTitle(
        p.schemaVersion ?? version.schema_version,
        p.fieldSchema ?? version.field_schema,
        p.formSchema ?? version.form_schema,
        template.title,
      );
      values.schema_version = authoring.schemaVersion;
      values.field_schema = JSON.stringify(authoring.fieldSchema);
      values.form_schema = JSON.stringify(authoring.formSchema);
      const saved = await update(client, 'template_versions', tenant, version.id, values, true);
      return commandResult(version.id, 'draft', { revision: Number(saved.revision) });
    }
    if (action === 'templates.publication') {
      const p = b(['versionId', 'expectedDraftRevision']);
      const template = await row(client, 'document_templates', tenant, id(target), true, true);
      checkRevision(template, context.expectedRevision);
      const version = p.versionId
        ? await row(client, 'template_versions', tenant, id(p.versionId), true, true)
        : (
            await client.query(
              "SELECT * FROM template_versions WHERE template_id=$1 AND state='draft' ORDER BY version_number DESC LIMIT 1 FOR UPDATE",
              [template.id],
            )
          ).rows[0];
      if (!version || version.template_id !== template.id || version.state !== 'draft') {
        throw new WorkflowError('TEMPLATE_VERSION_UNAVAILABLE', 409);
      }
      if (Number(version.schema_version) === 2) {
        checkRevision(version, Number(p.expectedDraftRevision));
      }
      const authoring = authoringWithTitle(
        version.schema_version,
        version.field_schema,
        version.form_schema,
        template.title,
      );
      const validation = await checkFormPublication(
        client,
        tenant,
        { ...version, form_schema: authoring.formSchema },
        context.requestId,
      );
      const contentHash = validation.schemaHash;
      if (authoring.schemaVersion === 2) {
        for (const binding of (authoring.formSchema as FormSchema).bindings) {
          await insert(
            client,
            'template_field_bindings',
            tenant,
            {
              template_version_id: version.id,
              field_key: binding.fieldKey,
              destination: binding.destination,
              review_required: true,
            },
            true,
          );
        }
      }
      await update(
        client,
        'template_versions',
        tenant,
        version.id,
        {
          state: 'published',
          published_at: currentIsoTime(),
          published_by_actor_id: tenant.userId,
          content_hash: contentHash,
          form_schema: JSON.stringify(authoring.formSchema),
        },
        true,
      );
      await update(
        client,
        'document_templates',
        tenant,
        template.id,
        { published_version_id: version.id },
        true,
      );
      return commandResult(template.id, 'published', { templateVersionId: version.id });
    }
    if (action === 'templates.validation') {
      b([]);
      const version = await row(client, 'template_versions', tenant, id(target), true, true);
      checkRevision(version, context.expectedRevision);
      return {
        id: version.id,
        ...(await checkFormPublication(client, tenant, version, context.requestId)),
      };
    }
    if (action === 'templates.preparation') {
      const p = b(['patientId', 'appointmentId', 'requirementId', 'templateVersionId', 'answers']);
      const patientId = id(p.patientId ?? target, 'patientId');
      await row(client, 'patients', tenant, patientId);
      const version = await row(
        client,
        'template_versions',
        tenant,
        id(p.templateVersionId),
        false,
        true,
      );
      if (version.state !== 'published') {
        throw new WorkflowError('TEMPLATE_NOT_PUBLISHED', 409);
      }
      const template = await row(
        client,
        'document_templates',
        tenant,
        version.template_id,
        false,
        true,
      );
      if (p.appointmentId) {
        const a = await row(client, 'appointments', tenant, id(p.appointmentId), false);
        if (a.patient_id !== patientId) {
          throw new WorkflowError('PATIENT_SCOPE_MISMATCH', 422);
        }
      }
      if (p.requirementId) {
        const r = await row(client, 'visit_requirements', tenant, id(p.requirementId), false);
        if (r.patient_id !== patientId || r.document_type_id !== template.document_type_id) {
          throw new WorkflowError('PATIENT_SCOPE_MISMATCH', 422);
        }
      }
      const authoring = authoringFromVersion(version);
      const { answers } = validateFormAnswers(authoring, p.answers ?? {}, true);
      const prepared = await insert(client, 'prepared_documents', tenant, {
        patient_id: patientId,
        appointment_id: p.appointmentId ?? null,
        requirement_id: p.requirementId ?? null,
        template_version_id: version.id,
        answers: JSON.stringify(answers),
        state: 'draft',
        created_by_actor_id: tenant.userId,
      });
      const created = await freezePrepared(client, tenant, prepared, {
        requestId: context.requestId,
      });
      if (p.requirementId) {
        await workForRequirement(
          client,
          tenant,
          await row(client, 'visit_requirements', tenant, p.requirementId as string),
          'review',
        );
      }
      return commandResult(prepared.id, 'ready', {
        documentId: created.document.id,
        documentVersionId: created.version.id,
      });
    }
    if (action === 'uploads.reservation') {
      return reserveUpload(
        client,
        tenant,
        target,
        b([
          'documentTypeId',
          'requirementId',
          'existingDocumentId',
          'baseVersionId',
          'file',
          'title',
        ]),
      );
    }
    if (action === 'uploads.completion') {
      return completeUpload(client, tenant, id(target), b(['sha256', 'sizeBytes']), context);
    }
    if (action === 'requests.create') {
      return createRequest(
        client,
        tenant,
        target,
        b([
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
    if (action === 'requests.cancellation') {
      const p = b(['reasonCode']);
      const request = await row(client, 'document_requests', tenant, id(target));
      checkRevision(request, context.expectedRevision);
      text(p.reasonCode, 'reasonCode', 80);
      if (request.state !== 'open') {
        throw new WorkflowError('REQUEST_TERMINAL', 409);
      }
      await closeRequest(client, tenant, request, 'cancelled');
      return commandResult(request.id, 'cancelled');
    }
    if (action === 'requests.reminders' || action === 'requests.reissue') {
      const p = b(['reasonCode']);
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
    if (action === 'work-items.assignment' || action === 'work-items.completion') {
      const p = b(['assigneeUserId', 'reasonCode']);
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
    throw new WorkflowError('UNKNOWN_COMMAND', 404);
  });
}

export { activity, operation } from './workflow/activity.js';
export { createGeneratedDocument, documentContent, observeContent } from './workflow/documents.js';
export { editState } from './workflow/edit-state.js';
export {
  exchangePatientSession,
  patientCommand,
  patientDecline,
  patientDocument,
  patientRequest,
  patientTransaction,
} from './workflow/patient-session.js';
export { patientCompletion } from './workflow/patient-signing.js';
export {
  patientUploadCompletion,
  patientUploadContent,
  patientUploadReservation,
} from './workflow/patient-uploads.js';
export { insert, update } from './workflow/records.js';
export { deliveryReceipt, issueGrant, localDelivery } from './workflow/requests.js';
export { availability, locationDate, providerAvailability } from './workflow/scheduling.js';
export { type WorkflowCapabilities, snapshot } from './workflow/snapshot.js';
export { freezePrepared, templatePreview } from './workflow/templates.js';
export { putUpload } from './workflow/uploads.js';
