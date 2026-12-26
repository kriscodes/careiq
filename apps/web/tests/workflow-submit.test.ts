import assert from 'node:assert/strict';
import test from 'node:test';
import { formTextKeys } from '../src/components/workflow/workspace/forms/form-text';
import { initialValues } from '../src/components/workflow/workspace/forms/initial-values';
import { submitForm } from '../src/components/workflow/workspace/forms/submit-form';
import type { FormValues, OpenModal } from '../src/components/workflow/workspace/workspace-model';
import { WorkflowInputError } from '../src/components/workflow/workflow-i18n';
import { insuranceCard, insuranceRequirement, patient, snapshot, visit } from './workflow-fixtures';

type Command = { resource: string; body: unknown; record?: string; method?: string };

/** Open a form, change some answers and submit it. Returns the command it sends. */
async function submit(
  modal: OpenModal,
  changes: FormValues = {},
  { file = null, response }: { file?: File | null; response?: unknown } = {},
) {
  const sent: Command[] = [];
  const records = snapshot();
  const result = await submitForm({
    modal,
    values: { ...initialValues(modal, records, '2026-10-16'), ...changes },
    file,
    snapshot: records,
    t: (key) => key,
    save: async (resource, body, record, method) => {
      sent.push({ resource, body, record: record?.id, method });
      return response;
    },
    upload: async (patientId, uploaded, input) => {
      sent.push({ resource: `upload ${patientId} ${uploaded.name}`, body: input });
      return response;
    },
  });
  assert.equal(sent.length, 1, 'a form sends one command');
  return { ...sent[0], result };
}
const refuses = (key: string, ...input: Parameters<typeof submit>) =>
  assert.rejects(submit(...input), (error) => {
    assert.ok(error instanceof WorkflowInputError);
    assert.equal(error.message, key);
    return true;
  });
const pdf = (size = 4, type = 'application/pdf') =>
  new File([new Uint8Array(size)], 'card.pdf', { type });

test('a new patient is created and opened; an edit updates that patient', async () => {
  const created = await submit(
    { kind: 'patient' },
    { firstName: ' Blair ', lastName: 'Example', email: ' ', phone: '555-0100' },
    { response: { id: 'patient-2' } },
  );
  assert.equal(created.resource, 'patients');
  assert.deepEqual(created.body, {
    firstName: 'Blair',
    lastName: 'Example',
    email: null,
    phone: '555-0100',
    dateOfBirth: null,
  });
  assert.equal(created.result.createdPatientId, 'patient-2');

  const edited = await submit({ kind: 'patient', patient }, {}, { response: { id: patient.id } });
  assert.deepEqual(
    [edited.resource, edited.method, edited.record],
    ['patients/patient-1', 'PATCH', patient.id],
  );
  assert.equal(edited.result.createdPatientId, undefined);
});

test('booking times are read in the location time zone and end after the chosen length', async () => {
  const booked = await submit(
    { kind: 'booking', patientId: patient.id },
    { scheduledAt: '2026-10-16T10:00', durationMinutes: '30', reason: '  ' },
  );
  assert.equal(booked.resource, 'appointments');
  assert.deepEqual(booked.body, {
    patientId: patient.id,
    providerId: 'provider-1',
    visitTypeId: 'visit-type-1',
    scheduledAt: '2026-10-16T14:00:00.000Z',
    endsAt: '2026-10-16T14:30:00.000Z',
    reason: null,
  });
  const moved = await submit({ kind: 'booking', appointment: visit });
  assert.deepEqual([moved.resource, moved.method], ['appointments/visit-1', 'PATCH']);
});

test('times that daylight saving skips or repeats are refused', async () => {
  const booking: OpenModal = { kind: 'booking', patientId: patient.id };
  await refuses('workflow.dates.gap', booking, { scheduledAt: '2026-03-08T02:30' });
  await refuses('workflow.dates.ambiguous', booking, { scheduledAt: '2026-11-01T01:30' });
  await refuses('workflow.dates.invalid', booking, { scheduledAt: 'tomorrow' });
});

test('an upload is checked before it is sent and keeps its place in the version history', async () => {
  const upload: OpenModal = {
    kind: 'upload',
    patientId: patient.id,
    document: insuranceCard,
    requirement: insuranceRequirement,
  };
  await refuses('workflow.text.chooseAFileToUpload', upload);
  for (const size of [0, 10 * 1024 * 1024 + 1]) {
    await refuses(
      'workflow.text.chooseANonemptyFileSmallerThan10MB',
      upload,
      {},
      { file: pdf(size) },
    );
  }
  await refuses('workflow.text.chooseAPDFJPEGOrPNGFile', upload, {}, { file: pdf(4, 'text/html') });

  const sent = await submit(upload, {}, { file: pdf(), response: { state: 'available' } });
  assert.equal(sent.resource, 'upload patient-1 card.pdf');
  assert.deepEqual(sent.body, {
    documentTypeId: 'type-insurance',
    existingDocumentId: insuranceCard.id,
    baseVersionId: 'version-1',
    requirementId: insuranceRequirement.id,
  });
  assert.equal(sent.result.processingNotice, undefined);
});

test('staff are told when an upload is held or needs a decision', async () => {
  const upload: OpenModal = { kind: 'upload', patientId: patient.id };
  const notice = async (response: unknown) =>
    (await submit(upload, {}, { file: pdf(), response })).result.processingNotice;
  assert.match((await notice({ state: 'quarantined' })) ?? '', /RemainsQuarantined/);
  assert.match((await notice({ promotion: 'requires_resolution' })) ?? '', /ResolveTheConflict/);
});

test('a review names its version, and a correction names the review it replaces', async () => {
  const review: OpenModal = { kind: 'review', document: insuranceCard, appointment: visit };
  await refuses('workflow.text.addANoteExplainingWhyYouAreCorrectingThisReview', review);
  const corrected = await submit(review, { reason: ' Wrong side ' });
  assert.equal(corrected.resource, 'document-versions/version-1/reviews');
  assert.deepEqual(corrected.body, {
    decision: 'accepted',
    reasonCode: 'staff_correction',
    note: 'Wrong side',
    supersedesReviewId: 'review-1',
    expectedDocumentRevision: 1,
    requirementIds: [insuranceRequirement.id],
  });

  const unreviewed = {
    ...insuranceCard,
    revision: 4,
    currentVersion: { id: 'version-1', status: 'available' },
  };
  const rejected = await submit(
    { kind: 'review', document: unreviewed },
    { decision: 'replacement_required', reason: 'Blurry' },
  );
  assert.deepEqual(rejected.body, {
    decision: 'replacement_required',
    reasonCode: 'replacement_required',
    note: 'Blurry',
    expectedDocumentRevision: 4,
    requirementIds: [],
  });
  await refuses('workflow.text.thereIsNoFileAvailableToReview', {
    kind: 'review',
    document: { id: 'empty', patientId: patient.id },
  });
});

test('actions that need a reason send it to the matching record', async () => {
  const request = { id: 'request-1', patientId: patient.id, status: 'open' };
  const records = { document: insuranceCard, requirement: insuranceRequirement, request };
  const resources: Partial<Record<OpenModal['kind'], string>> = {
    archive: 'documents/document-1/archive',
    restore: 'documents/document-1/restore',
    waiver: 'requirements/requirement-insurance/waiver',
    revoke: 'requirements/requirement-insurance/waiver-revocation',
    'request-cancel': 'requests/request-1/cancellation',
  };
  for (const [kind, resource] of Object.entries(resources) as [OpenModal['kind'], string][]) {
    const sent = await submit({ kind, ...records }, { reason: 'entered_in_error' });
    assert.equal(sent.resource, resource);
    assert.deepEqual(sent.body, { reasonCode: 'entered_in_error' });
    assert.ok(sent.record, `${kind} sends the record so its revision can be checked`);
    await refuses(
      'workflow.text.keepTheReasonTo80CharactersOrFewer',
      { kind, ...records },
      { reason: 'x'.repeat(81) },
    );
  }
});

test('visit changes go to that visit, and a checklist is replaced only once confirmed', async () => {
  const cancelled = await submit(
    { kind: 'cancel', appointment: visit },
    { reasonCode: 'other', reason: 'Office closed' },
  );
  assert.equal(cancelled.resource, 'appointments/visit-1/cancellation');
  assert.deepEqual(cancelled.body, { reasonCode: 'other', note: 'Office closed' });

  const reconcile: OpenModal = { kind: 'reconcile', appointment: visit };
  await refuses(
    'workflow.text.confirmThatYouWantToReplaceThisVisitSRequirementSnapshot',
    reconcile,
  );
  const replaced = await submit(reconcile, { apply: 'yes' });
  assert.equal(replaced.resource, 'appointments/visit-1/requirements/reconciliation');

  const linked = await submit(
    { kind: 'evidence', requirement: insuranceRequirement, patientId: patient.id },
    { documentVersionId: 'version-1' },
  );
  assert.equal(linked.resource, 'requirements/requirement-insurance/evidence');
  assert.deepEqual(linked.body, { documentVersionId: 'version-1' });
});

test('a document request asks for chosen requirements and ends at local closing times', async () => {
  const request: OpenModal = { kind: 'request', patientId: patient.id };
  await refuses('workflow.text.chooseAtLeastOneVisitRequirementToRequest', request);
  const sent = await submit(
    request,
    { documentTypeIds: 'one,two', expiresAt: '2026-10-20' },
    { response: { localReviewPath: '/patient-workflow#token' } },
  );
  assert.equal(sent.resource, 'requests');
  assert.deepEqual(sent.body, {
    patientId: patient.id,
    appointmentId: null,
    purpose: 'collection',
    recipient: { name: 'Avery Example', channel: 'email', address: 'avery@example.test' },
    dueAt: '2026-10-16T21:00:00.000Z',
    expiresAt: '2026-10-21T03:59:00.000Z',
    items: [{ requirementId: 'one' }, { requirementId: 'two' }],
  });
  assert.equal(sent.result.localReviewPath, '/patient-workflow#token');
});

test('a signature request needs one requirement and the file to sign', async () => {
  const request: OpenModal = { kind: 'request', patientId: patient.id };
  const message = 'workflow.text.selectOneRequirementAndAPreparedSourceDocumentForSigning';
  const signature = { purpose: 'signature', documentTypeIds: 'one' };
  await refuses(message, request, signature);
  await refuses(message, request, {
    ...signature,
    documentTypeIds: 'one,two',
    sourceDocumentVersionId: 'version-1',
  });
  const sent = await submit(request, { ...signature, sourceDocumentVersionId: 'version-1' });
  assert.deepEqual((sent.body as { items: unknown }).items, [
    { requirementId: 'one', sourceDocumentVersionId: 'version-1' },
  ]);
});

test('templates are created once, then changed by adding versions', async () => {
  const fields = [{ key: 'pharmacy', label: 'Pharmacy', type: 'text' }];
  const answers = { title: ' Intake ', content: 'Text', templateFields: JSON.stringify(fields) };
  await refuses(
    'workflow.text.giveEveryFieldALabel',
    { kind: 'template' },
    { templateFields: JSON.stringify([{ ...fields[0], label: ' ' }]) },
  );
  const created = await submit({ kind: 'template' }, { ...answers, documentTypeId: 'type' });
  assert.equal(created.resource, 'templates');
  assert.deepEqual(created.body, {
    title: 'Intake',
    documentTypeId: 'type',
    content: 'Text',
    fieldSchema: fields,
  });
  const template = { id: 'template-1', name: 'Intake' };
  const draft = await submit({ kind: 'template', template }, answers);
  assert.equal(draft.resource, 'templates/template-1/versions');
  assert.deepEqual(draft.body, { content: 'Text', fieldSchema: fields });
});

test('a prepared document uses the published version and turns checkboxes into yes or no', async () => {
  const template = {
    id: 'template-1',
    name: 'Consent',
    publishedVersionId: 'published',
    versions: [
      {
        id: 'published',
        fieldSchema: [
          { key: 'agree', label: 'I agree', type: 'checkbox' },
          { key: 'note', label: 'Note', type: 'text' },
        ],
      },
      { id: 'draft' },
    ],
  };
  const sent = await submit(
    { kind: 'prepare', template },
    { patientId: patient.id, answer_agree: 'true', answer_note: 'true' },
  );
  assert.equal(sent.resource, 'templates/template-1/preparations');
  assert.deepEqual(sent.body, {
    patientId: patient.id,
    templateVersionId: 'published',
    answers: { agree: true, note: 'true' },
  });
  await refuses('workflow.text.publishATemplateBeforePreparingAPatientDocument', {
    kind: 'prepare',
    template: { ...template, publishedVersionId: null },
  });
});

test('headings and messages say whether staff are adding or changing a record', () => {
  assert.notEqual(
    formTextKeys({ kind: 'patient' }).title,
    formTextKeys({ kind: 'patient', patient }).title,
  );
  assert.equal(formTextKeys({ kind: 'booking' }).submit, 'workflow.booking.submit');
  assert.equal(
    formTextKeys({ kind: 'booking', appointment: visit }).submit,
    'workflow.text.saveChanges',
  );
  assert.match(formTextKeys({ kind: 'upload' }).saved, /ProcessingStatus/);
  assert.equal(formTextKeys({ kind: 'archive' }).saved, 'workflow.text.changesSaved');
});
