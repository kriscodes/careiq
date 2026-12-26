import type { TenantContext } from '../../middleware/tenant-context.js';
import {
  type FormSchema,
  authoringFromVersion,
  authoringHash,
  renderFormTemplate,
  validateAuthoring,
  validateFormAnswers,
} from '../../workflow/forms.js';
import { WorkflowError, body, checkRevision, fingerprint, id } from '../../workflow/policy.js';
import { maximumFileBytes, readPrivate, sha256 } from '../../workflow/storage.js';
import { type QueryClient, row, scoped } from '../../workflow/transaction.js';
import { recordWorkflowAudit } from '../workflow-audit.js';
import { createGeneratedDocument } from './documents.js';
import { insert, update } from './records.js';

export async function checkFormPublication(
  client: QueryClient,
  tenant: TenantContext,
  version: Record<string, any>,
  requestId: string,
) {
  const authoring = authoringFromVersion(version),
    schemaHash = authoringHash(version, authoring);
  const { answers } = validateFormAnswers(authoring, {}, false);
  const bytes = await renderFormTemplate(
    authoring.schemaVersion === 2
      ? ((authoring.formSchema as FormSchema).documentTitle ?? 'Template preview')
      : 'Template preview',
    version.content,
    authoring,
    answers,
  );
  if (bytes.length > maximumFileBytes) {
    throw new WorkflowError('TEMPLATE_OUTPUT_TOO_LARGE', 422);
  }
  await insert(
    client,
    'template_publication_checks',
    tenant,
    {
      template_version_id: version.id,
      draft_revision: Number(version.revision),
      schema_hash: schemaHash,
      ruleset_version: 'careiq-form-publication-v2',
      results: JSON.stringify({ valid: true, issues: [], previewRendered: true }),
      checked_by_actor_id: tenant.userId,
    },
    true,
  );
  await recordWorkflowAudit(client, tenant, {
    action: 'templates.validation.checked',
    entityType: 'template_version',
    entityId: version.id,
    requestId,
    metadata: { revision: Number(version.revision), sourceHash: schemaHash },
  });
  return {
    valid: true,
    issues: [],
    templateVersionId: version.id,
    draftRevision: Number(version.revision),
    schemaHash,
  };
}

export async function templatePreview(
  tenant: TenantContext,
  versionId: string,
  input: unknown,
  expectedRevision: number,
  requestId: string,
) {
  const p = body(input, ['answers']);
  return scoped(
    tenant,
    async (client) => {
      const version = await row(client, 'template_versions', tenant, id(versionId), false, true);
      checkRevision(version, expectedRevision);
      const authoring = authoringFromVersion(version),
        { answers } = validateFormAnswers(authoring, p.answers ?? {}, false),
        bytes = await renderFormTemplate(
          authoring.schemaVersion === 2
            ? ((authoring.formSchema as FormSchema).documentTitle ?? 'Template preview')
            : 'Template preview',
          version.content,
          authoring,
          answers,
        );
      if (bytes.length > maximumFileBytes) {
        throw new WorkflowError('TEMPLATE_OUTPUT_TOO_LARGE', 422);
      }
      await recordWorkflowAudit(client, tenant, {
        action: 'templates.preview.authorized',
        entityType: 'template_version',
        entityId: version.id,
        requestId,
        metadata: { revision: Number(version.revision), byteCount: bytes.length },
      });
      return { bytes, contentType: 'application/pdf', filename: 'template-preview.pdf' };
    },
    requestId,
  );
}

export async function freezePrepared(
  client: QueryClient,
  tenant: TenantContext,
  prepared: Record<string, any>,
  context: { requestId: string; patientRequestId?: string },
) {
  if (!['draft', 'preparing'].includes(prepared.state)) {
    throw new WorkflowError('PREPARED_DOCUMENT_FROZEN', 409);
  }
  const version = await row(
    client,
    'template_versions',
    tenant,
    prepared.template_version_id,
    false,
    true,
  );
  if (version.state !== 'published' && !(context.patientRequestId && version.state === 'retired')) {
    throw new WorkflowError('TEMPLATE_NOT_PUBLISHED', 409);
  }
  const template = await row(
      client,
      'document_templates',
      tenant,
      version.template_id,
      false,
      true,
    ),
    authoring = authoringFromVersion(version),
    evaluated = validateFormAnswers(authoring, prepared.answers, true);
  const documentTitle =
    authoring.schemaVersion === 2
      ? ((authoring.formSchema as FormSchema).documentTitle ?? template.title)
      : template.title;
  const bytes = await renderFormTemplate(
    documentTitle,
    version.content,
    authoring,
    evaluated.answers,
  );
  if (bytes.length > maximumFileBytes) {
    throw new WorkflowError('TEMPLATE_OUTPUT_TOO_LARGE', 422);
  }
  const created = await createGeneratedDocument(client, tenant, {
    patientId: prepared.patient_id,
    documentTypeId: template.document_type_id,
    title: documentTitle,
    source: 'template_generated',
    templateVersionId: version.id,
    bytes,
    requestId: context.patientRequestId,
    structuredAnswers: evaluated.answers,
    answersSchemaVersion: authoring.schemaVersion,
    rendererReference: 'careiq-guided-form-renderer-v2',
  });
  if (sha256(await readPrivate(created.file.storage_key)) !== created.file.sha256) {
    throw new WorkflowError('STORAGE_INTEGRITY_FAILURE', 503);
  }
  const submission = await insert(client, 'form_submissions', tenant, {
    patient_id: prepared.patient_id,
    prepared_document_id: prepared.id,
    template_version_id: version.id,
    request_id: context.patientRequestId ?? null,
    document_version_id: created.version.id,
    schema_version: authoring.schemaVersion,
    answers: JSON.stringify(evaluated.answers),
    active_field_keys: JSON.stringify(evaluated.activeFieldKeys),
    ruleset_version: evaluated.rulesetVersion,
    schema_hash: authoringHash(version, authoring),
    answers_hash: fingerprint(evaluated.answers),
    locale:
      authoring.schemaVersion === 2 ? (authoring.formSchema as FormSchema).defaultLocale : 'en',
    submitted_by_actor_id: tenant.userId,
  });
  const bindings = (
    await client.query(
      'SELECT * FROM template_field_bindings WHERE template_version_id=$1 AND practice_id=$2',
      [version.id, tenant.practiceId],
    )
  ).rows;
  for (const binding of bindings) {
    if (Object.hasOwn(evaluated.answers, binding.field_key)) {
      const value = JSON.stringify(evaluated.answers[binding.field_key]);
      if (context.patientRequestId) {
        await client.query(
          'INSERT INTO form_change_candidates(practice_id,location_id,patient_id,submission_id,binding_id,request_id,proposed_value) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',
          [
            tenant.practiceId,
            tenant.locationId,
            prepared.patient_id,
            submission.id,
            binding.id,
            context.patientRequestId,
            value,
          ],
        );
      } else {
        await insert(client, 'form_change_candidates', tenant, {
          patient_id: prepared.patient_id,
          submission_id: submission.id,
          binding_id: binding.id,
          request_id: null,
          proposed_value: value,
        });
      }
    }
  }
  await update(client, 'prepared_documents', tenant, prepared.id, {
    answers: JSON.stringify(evaluated.answers),
    state: 'ready',
    rendered_source_version_id: created.version.id,
  });
  await recordWorkflowAudit(client, tenant, {
    action: 'forms.submission.frozen',
    entityType: 'form_submission',
    entityId: submission.id,
    requestId: context.requestId,
    resources: [
      {
        resourceType: 'form_submission',
        resourceId: submission.id,
        patientId: prepared.patient_id,
      },
      {
        resourceType: 'document_version',
        resourceId: created.version.id,
        patientId: prepared.patient_id,
      },
    ],
    metadata: {
      sourceHash: submission.schema_hash,
      outputHash: created.file.sha256,
      templateVersionId: version.id,
    },
    changes: [
      {
        resourceType: 'form_submission',
        resourceId: submission.id,
        fieldPath: 'answers',
        captureMode: 'protected_reference',
        protectedReference: submission.id,
      },
    ],
  });
  return { ...created, submission };
}

export function authoringWithTitle(
  schemaVersion: unknown,
  fields: unknown,
  schema: unknown,
  title: string,
) {
  const authoring = validateAuthoring(schemaVersion, fields, schema);
  if (authoring.schemaVersion === 2) {
    (authoring.formSchema as FormSchema).documentTitle = title;
  }
  return authoring;
}
