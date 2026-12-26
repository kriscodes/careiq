import {
  patientName,
  type TemplateField,
  type WorkflowPatient,
  type WorkflowRecord,
  type WorkflowSnapshot,
} from '@/lib/api/workflow';
import { instantFromLocal } from '@/lib/workflow-dates';
import { WorkflowInputError } from '../../workflow-i18n';
import { docVersion, type FormValues, type OpenModal } from '../workspace-model';

type Submission = {
  modal: OpenModal;
  values: FormValues;
  file: File | null;
  snapshot: WorkflowSnapshot;
  t: (key: string) => string;
  /** Send one command. The caller adds the idempotency key and the record's revision. */
  save: (
    resource: string,
    body: unknown,
    record?: WorkflowRecord,
    method?: 'PATCH',
  ) => Promise<unknown>;
  upload: (patientId: string, file: File, input: Record<string, unknown>) => Promise<unknown>;
};
/** What the workspace should show after a save, besides closing the form. */
type SubmissionResult = {
  createdPatientId?: string;
  processingNotice?: string;
  localReviewPath?: string;
};

const maxUploadBytes = 10 * 1024 * 1024;
const uploadTypes = ['application/pdf', 'image/jpeg', 'image/png'];
const ids = (value?: string) => (value ?? '').split(',').filter(Boolean);

function locationInstant(value: string, { snapshot, t }: Submission) {
  try {
    return instantFromLocal(value, snapshot.timeZone);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '';
    throw new WorkflowInputError(
      t(
        message.includes('twice') || message.includes('ambiguous')
          ? 'workflow.dates.ambiguous'
          : message.includes('does not exist') || message.includes('clocks')
            ? 'workflow.dates.gap'
            : 'workflow.dates.invalid',
      ),
    );
  }
}

async function savePatient({ modal: { patient }, values, save }: Submission) {
  const saved = (await save(
    patient ? `patients/${patient.id}` : 'patients',
    {
      firstName: values.firstName.trim(),
      lastName: values.lastName.trim(),
      email: values.email.trim() || null,
      phone: values.phone.trim() || null,
      dateOfBirth: values.dateOfBirth || null,
    },
    patient,
    patient ? 'PATCH' : undefined,
  )) as WorkflowPatient | undefined;
  return { createdPatientId: patient ? undefined : saved?.id };
}

async function saveBooking(submission: Submission) {
  const {
    modal: { appointment },
    values,
    save,
  } = submission;
  const scheduledAt = locationInstant(values.scheduledAt, submission);
  const durationMs = Number(values.durationMinutes) * 60000;
  await save(
    appointment ? `appointments/${appointment.id}` : 'appointments',
    {
      patientId: values.patientId,
      providerId: values.providerId || null,
      visitTypeId: values.visitTypeId || null,
      scheduledAt,
      endsAt: new Date(Date.parse(scheduledAt) + durationMs).toISOString(),
      reason: values.reason?.trim() || null,
    },
    appointment,
    appointment ? 'PATCH' : undefined,
  );
}

async function replaceChecklist({ modal: { appointment }, values, t, save }: Submission) {
  if (!appointment) {
    return;
  }
  if (values.apply !== 'yes') {
    throw new WorkflowInputError(
      t('workflow.text.confirmThatYouWantToReplaceThisVisitSRequirementSnapshot'),
    );
  }
  await save(
    `appointments/${appointment.id}/requirements/reconciliation`,
    { apply: true },
    appointment,
  );
}

async function linkEvidence({ modal: { requirement }, values, save }: Submission) {
  if (requirement) {
    await save(
      `requirements/${requirement.id}/evidence`,
      { documentVersionId: values.documentVersionId },
      requirement,
    );
  }
}

async function cancelAppointment({ modal: { appointment }, values, save }: Submission) {
  if (appointment) {
    await save(
      `appointments/${appointment.id}/cancellation`,
      { reasonCode: values.reasonCode, note: values.reason?.trim() },
      appointment,
    );
  }
}

async function uploadDocument({
  modal: { document, requirement },
  values,
  file,
  t,
  upload,
}: Submission) {
  if (!file) {
    throw new WorkflowInputError(t('workflow.text.chooseAFileToUpload'));
  }
  if (!file.size || file.size > maxUploadBytes) {
    throw new WorkflowInputError(t('workflow.text.chooseANonemptyFileSmallerThan10MB'));
  }
  if (!uploadTypes.includes(file.type)) {
    throw new WorkflowInputError(t('workflow.text.chooseAPDFJPEGOrPNGFile'));
  }
  const result = (await upload(values.patientId, file, {
    documentTypeId: values.documentTypeId,
    existingDocumentId: document?.id,
    baseVersionId: document?.currentVersionId ?? (document && docVersion(document)?.id),
    ...(requirement ? { requirementId: requirement.id } : {}),
  })) as { state?: string; promotion?: string };
  if (result.state === 'quarantined') {
    return {
      processingNotice: t(
        'workflow.text.theFileWasReceivedButSafetyChecksCouldNotFinishItRemainsQuarantinedAndCannotBeReviewedContactYourAdministratorToRestoreScanning',
      ),
    };
  }
  if (result.promotion === 'requires_resolution') {
    return {
      processingNotice: t(
        'workflow.text.yourFilePassedSafetyChecksButAnotherVersionChangedInTheMeantimeOpenItsVersionHistoryAndSelectMakeCurrentToResolveTheConflict',
      ),
    };
  }
}

async function reviewDocument({ modal, values, t, save }: Submission) {
  const { document, versionId } = modal;
  if (!document) {
    return;
  }
  const version = docVersion(document, versionId);
  const note = values.reason?.trim();
  if (version?.review && !note) {
    throw new WorkflowInputError(
      t('workflow.text.addANoteExplainingWhyYouAreCorrectingThisReview'),
    );
  }
  if (!version) {
    throw new WorkflowInputError(t('workflow.text.thereIsNoFileAvailableToReview'));
  }
  await save(`document-versions/${version.id}/reviews`, {
    decision: values.decision,
    ...(values.decision === 'replacement_required'
      ? { reasonCode: 'replacement_required' }
      : version.review
        ? { reasonCode: 'staff_correction' }
        : {}),
    note,
    ...(version.review?.id ? { supersedesReviewId: version.review.id } : {}),
    expectedDocumentRevision: document.revision ?? document.concurrency?.revision ?? 1,
    requirementIds: ids(values.requirementIds),
  });
}

async function archiveOrRestore({ modal: { kind, document }, values, save }: Submission) {
  if (document) {
    await save(`documents/${document.id}/${kind}`, { reasonCode: values.reason?.trim() }, document);
  }
}

async function waiveOrRevoke({ modal: { kind, requirement }, values, save }: Submission) {
  if (requirement) {
    await save(
      `requirements/${requirement.id}/${kind === 'waiver' ? 'waiver' : 'waiver-revocation'}`,
      { reasonCode: values.reason?.trim() },
      requirement,
    );
  }
}

async function requestDocuments(submission: Submission) {
  const { values, snapshot, t, save } = submission;
  const patient = snapshot.patients.find((p) => p.id === values.patientId);
  const requirementIds = ids(values.documentTypeIds);
  const { sourceDocumentVersionId } = values;
  const isSignature = values.purpose === 'signature';
  if (!requirementIds.length) {
    throw new WorkflowInputError(t('workflow.text.chooseAtLeastOneVisitRequirementToRequest'));
  }
  if (isSignature && (!sourceDocumentVersionId || requirementIds.length !== 1)) {
    throw new WorkflowInputError(
      t('workflow.text.selectOneRequirementAndAPreparedSourceDocumentForSigning'),
    );
  }
  const endOfDay = (date: string, time: string) =>
    date ? locationInstant(`${date}T${time}`, submission) : null;
  const saved = (await save('requests', {
    patientId: values.patientId,
    appointmentId: values.appointmentId || null,
    purpose: values.purpose,
    recipient: {
      name: patient ? patientName(patient) : t('workflow.labels.patientUnavailable'),
      channel: 'email',
      address: values.recipientEmail,
    },
    dueAt: endOfDay(values.dueAt, '17:00'),
    expiresAt: endOfDay(values.expiresAt, '23:59'),
    items: requirementIds.map((requirementId) => ({
      requirementId,
      ...(isSignature ? { sourceDocumentVersionId } : {}),
    })),
  })) as { localReviewPath?: string } | undefined;
  return { localReviewPath: saved?.localReviewPath };
}

async function cancelRequest({ modal: { request }, values, save }: Submission) {
  if (request) {
    await save(
      `requests/${request.id}/cancellation`,
      { reasonCode: values.reason?.trim() },
      request,
    );
  }
}

async function saveTemplate({ modal: { template }, values, t, save }: Submission) {
  const fieldSchema = JSON.parse(values.templateFields ?? '[]') as TemplateField[];
  if (fieldSchema.some((field) => !field.label.trim())) {
    throw new WorkflowInputError(t('workflow.text.giveEveryFieldALabel'));
  }
  const { content } = values;
  if (template) {
    await save(`templates/${template.id}/versions`, { content, fieldSchema }, template);
  } else {
    await save('templates', {
      title: values.title.trim(),
      documentTypeId: values.documentTypeId,
      content,
      fieldSchema,
    });
  }
}

async function prepareDocument({ modal: { template }, values, t, save }: Submission) {
  if (!template) {
    return;
  }
  const version = template.versions?.find((v) => v.id === template.publishedVersionId);
  if (!version) {
    throw new WorkflowInputError(
      t('workflow.text.publishATemplateBeforePreparingAPatientDocument'),
    );
  }
  const fields = version.fieldSchema ?? version.fields ?? [];
  const answers = Object.entries(values)
    .filter(([name]) => name.startsWith('answer_'))
    .map(([name, value]) => {
      const key = name.slice('answer_'.length);
      const isCheckbox = fields.find((field) => field.key === key)?.type === 'checkbox';
      return [key, isCheckbox ? value === 'true' : value];
    });
  await save(
    `templates/${template.id}/preparations`,
    {
      patientId: values.patientId,
      templateVersionId: version.id,
      answers: Object.fromEntries(answers),
    },
    template,
  );
}

const submitters: Record<
  OpenModal['kind'],
  (submission: Submission) => Promise<SubmissionResult | void>
> = {
  patient: savePatient,
  booking: saveBooking,
  upload: uploadDocument,
  review: reviewDocument,
  archive: archiveOrRestore,
  restore: archiveOrRestore,
  cancel: cancelAppointment,
  request: requestDocuments,
  'request-cancel': cancelRequest,
  template: saveTemplate,
  prepare: prepareDocument,
  waiver: waiveOrRevoke,
  revoke: waiveOrRevoke,
  reconcile: replaceChecklist,
  evidence: linkEvidence,
};
const codedReasons: OpenModal['kind'][] = [
  'archive',
  'restore',
  'waiver',
  'revoke',
  'request-cancel',
];

/** Check a form's answers and send the matching command. Input problems throw a readable error. */
export async function submitForm(submission: Submission): Promise<SubmissionResult> {
  const { modal, values, t } = submission;
  if (codedReasons.includes(modal.kind) && (values.reason?.trim().length ?? 0) > 80) {
    throw new WorkflowInputError(t('workflow.text.keepTheReasonTo80CharactersOrFewer'));
  }
  return (await submitters[modal.kind](submission)) ?? {};
}
