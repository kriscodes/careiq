import {
  type FormSchema,
  authoringFromVersion,
  validateFormAnswers,
} from '../../../workflow/forms.js';
import { WorkflowError, body, checkRevision, id, text } from '../../../workflow/policy.js';
import { row } from '../../../workflow/transaction.js';
import { commandResult, currentIsoTime, insert, update } from '../records.js';
import { workForRequirement } from '../requirements.js';
import { authoringWithTitle, checkFormPublication, freezePrepared } from '../templates.js';
import type { CommandHandlers, WorkflowCommand } from './types.js';

async function saveTemplate({ client, tenant, action, target, input, context }: WorkflowCommand) {
  const p = body(
    input,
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

async function createTemplateVersion({ client, tenant, target, input, context }: WorkflowCommand) {
  const p = body(input, ['content', 'fieldSchema', 'schemaVersion', 'formSchema']);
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

async function updateTemplateVersion({ client, tenant, target, input, context }: WorkflowCommand) {
  const p = body(input, ['content', 'fieldSchema', 'schemaVersion', 'formSchema']);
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

async function publishTemplate({ client, tenant, target, input, context }: WorkflowCommand) {
  const p = body(input, ['versionId', 'expectedDraftRevision']);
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

async function validateTemplate({ client, tenant, target, input, context }: WorkflowCommand) {
  body(input, []);
  const version = await row(client, 'template_versions', tenant, id(target), true, true);
  checkRevision(version, context.expectedRevision);
  return {
    id: version.id,
    ...(await checkFormPublication(client, tenant, version, context.requestId)),
  };
}

async function prepareDocument({ client, tenant, target, input, context }: WorkflowCommand) {
  const p = body(input, [
    'patientId',
    'appointmentId',
    'requirementId',
    'templateVersionId',
    'answers',
  ]);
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

export const templateCommands: CommandHandlers = {
  'templates.create': saveTemplate,
  'templates.update': saveTemplate,
  'templates.versions': createTemplateVersion,
  'templates.version-update': updateTemplateVersion,
  'templates.publication': publishTemplate,
  'templates.validation': validateTemplate,
  'templates.preparation': prepareDocument,
};
