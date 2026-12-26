import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type SetStateAction } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RequestCards } from '../src/components/workflow/workspace/RequestCards';
import {
  ReadinessStrip,
  WorkflowMoreButton,
} from '../src/components/workflow/workspace/WorkspaceParts';
import { BookingFields } from '../src/components/workflow/workspace/forms/BookingFields';
import { toggleId } from '../src/components/workflow/workspace/forms/FormField';
import { TemplateFields } from '../src/components/workflow/workspace/forms/TemplateFields';
import { WorkflowForm } from '../src/components/workflow/workspace/forms/WorkflowForm';
import { initialValues } from '../src/components/workflow/workspace/forms/initial-values';
import type { OpenModal } from '../src/components/workflow/workspace/workspace-model';
import type { TemplateField, WorkflowRequest, WorkflowSnapshot } from '../src/lib/api/workflow';
import {
  adapter,
  insuranceCard,
  insuranceRequirement,
  patient,
  press,
  snapshot,
  visit,
} from './workflow-fixtures';

function form(modal: OpenModal, records: WorkflowSnapshot = snapshot()) {
  return renderToStaticMarkup(
    createElement(WorkflowForm, {
      modal,
      snapshot: records,
      date: '2026-10-16',
      adapter,
      onSubmit: async () => {},
      onBusyChange() {},
      onClose() {},
    }),
  );
}
const input = (html: string, name: string) =>
  html.match(new RegExp(`<(?:input|select|textarea)[^>]*name="${name}"[^>]*>`))?.[0] ?? '';
const options = (html: string, name: string) =>
  [
    ...(html
      .match(new RegExp(`<select[^>]*name="${name}"[^>]*>(.*?)</select>`))?.[1]
      .matchAll(/<option value="([^"]*)"/g) ?? []),
  ].map((match) => match[1]);

test('a new patient form is empty and an edit form is filled in', () => {
  const empty = form({ kind: 'patient' });
  assert.match(input(empty, 'firstName'), /required=""/);
  assert.match(input(empty, 'firstName'), /value=""/);
  assert.doesNotMatch(input(empty, 'email'), /required/);
  const edit = form({ kind: 'patient', patient: { ...patient, dateOfBirth: '1990-02-03T00:00Z' } });
  assert.match(input(edit, 'firstName'), /value="Avery"/);
  assert.match(input(edit, 'dateOfBirth'), /value="1990-02-03"/);
});

test('booking starts at 9:00 with the visit length, and editing keeps the local time', () => {
  const booking = form({ kind: 'booking', patientId: patient.id });
  assert.match(input(booking, 'scheduledAt'), /value="2026-10-16T09:00"/);
  assert.match(input(booking, 'durationMinutes'), /value="45"/);
  assert.match(booking, /America\/New_York/);
  assert.match(booking, /<option value="patient-1" selected="">/);

  const slot = form({
    kind: 'booking',
    initialScheduledAt: '2026-10-17T15:30:00Z',
    initialDurationMinutes: 20,
  });
  assert.match(input(slot, 'scheduledAt'), /value="2026-10-17T11:30"/);
  assert.match(input(slot, 'durationMinutes'), /value="20"/);

  const edit = form({ kind: 'booking', appointment: visit });
  assert.match(input(edit, 'scheduledAt'), /value="2026-10-16T10:00"/);
  assert.match(input(edit, 'durationMinutes'), /value="45"/);
  assert.match(edit, /Annual visit/);
});

test('editing a visit keeps its patient available when that patient is not loaded', () => {
  const html = form(
    {
      kind: 'booking',
      appointment: { ...visit, patient: { id: patient.id, displayName: 'Avery Example' } },
    },
    snapshot({ patients: [] }),
  );
  assert.deepEqual(options(html, 'patientId'), ['', 'patient-1']);
});

test('availability cannot be checked before a provider is chosen', () => {
  const html = form({ kind: 'booking' }, snapshot({ providers: [] }));
  assert.match(html, /wf-booking-availability" disabled=""/);
});

test('checking times for an existing visit ignores the time that visit already holds', () => {
  const requested: string[] = [];
  const modal: OpenModal = { kind: 'booking', appointment: visit };
  press(
    BookingFields,
    {
      modal,
      snapshot: snapshot(),
      values: initialValues(modal, snapshot(), '2026-10-16'),
      set() {},
      onError() {},
      adapter: {
        ...adapter,
        detail: <T>(resource: string) => {
          requested.push(resource);
          return Promise.resolve({ slots: [] } as T);
        },
      },
    },
    'Check Available Times',
  );
  const query = new URLSearchParams(requested[0].split('?')[1]);
  assert.equal(query.get('excludeAppointmentId'), visit.id);
  assert.equal(query.get('providerId'), 'provider-1');
  assert.equal(query.get('date'), '2026-10-16');
  assert.equal(query.get('durationMinutes'), '45');
});

test('building a template adds, and removes, one field at a time', () => {
  let fields: TemplateField[] = [{ key: 'first', label: 'First', type: 'text' }];
  const modal: OpenModal = { kind: 'template' };
  const props = () => ({
    modal,
    snapshot: snapshot(),
    values: initialValues(modal, snapshot(), '2026-10-16'),
    set() {},
    fields,
    onFields: (update: SetStateAction<TemplateField[]>) => {
      fields = typeof update === 'function' ? update(fields) : update;
    },
  });
  press(TemplateFields, props(), '＋ Add Field');
  assert.equal(fields.length, 2);
  assert.deepEqual({ ...fields[1], key: '' }, { key: '', label: '', type: 'text', required: true });
  assert.notEqual(fields[1].key, 'first');
  fields = fields.slice(0, 1);
  press(TemplateFields, props(), 'Remove Field');
  assert.deepEqual(fields, []);
});

test('ticking a requirement adds it once and unticking removes only that one', () => {
  assert.equal(toggleId('', 'a', true), 'a');
  assert.equal(toggleId('a', 'b', true), 'a,b');
  assert.equal(toggleId('a,b', 'a', false), 'b');
  assert.equal(toggleId('b', 'b', false), '');
});

test('an upload names the document it will replace', () => {
  const html = form({ kind: 'upload', patientId: patient.id, document: insuranceCard });
  assert.match(html, /accept="application\/pdf,image\/jpeg,image\/png"/);
  assert.match(html, /Insurance card front/);
});

test('a review lists only open matching requirements and needs a note to correct a decision', () => {
  const requirement = (id: string, changes = {}) => ({ ...insuranceRequirement, id, ...changes });
  const html = form(
    { kind: 'review', document: insuranceCard, appointment: visit },
    snapshot({
      appointments: [
        {
          ...visit,
          requirements: [
            requirement('open', { label: 'Open requirement' }),
            requirement('waived', { label: 'Waived requirement', lifecycleState: 'waived' }),
            requirement('other', { label: 'Other type', documentTypeId: 'type-consent' }),
          ],
        },
        {
          ...visit,
          id: 'cancelled',
          status: 'cancelled',
          requirements: [requirement('cancelled', { label: 'Cancelled visit' })],
        },
      ],
    }),
  );
  assert.match(html, /Open requirement/);
  assert.doesNotMatch(html, /Waived requirement|Other type|Cancelled visit/);
  assert.match(input(html, 'reason'), /required=""/, 'the version already has a review');
  assert.match(html, /card\.png/);
});

test('each reason form offers its own reasons', () => {
  const reasons: Partial<Record<OpenModal['kind'], string[]>> = {
    archive: ['duplicate', 'superseded', 'entered_in_error'],
    restore: ['archived_in_error', 'needed_for_care'],
    waiver: ['not_applicable', 'clinician_directed', 'patient_declined'],
    revoke: ['entered_in_error', 'policy_change', 'new_evidence_needed'],
    'request-cancel': ['no_longer_needed', 'entered_in_error', 'patient_requested'],
  };
  for (const [kind, expected] of Object.entries(reasons)) {
    const html = form({ kind: kind as OpenModal['kind'], document: insuranceCard });
    assert.deepEqual(options(html, 'reason'), ['', ...expected], kind);
    assert.match(input(html, 'reason'), /required=""/, kind);
  }
});

test('cancelling needs details and replacing a checklist needs confirmation', () => {
  const cancel = form({ kind: 'cancel', appointment: visit });
  assert.match(input(cancel, 'reason'), /required=""/);
  assert.match(cancel, /wf-destructive/);
  assert.match(form({ kind: 'reconcile', appointment: visit }), /type="checkbox" required=""/);
});

test('a request offers only requirements the patient can still complete', () => {
  const html = form(
    { kind: 'request', patientId: patient.id },
    snapshot({
      appointments: [
        {
          ...visit,
          requirements: [
            insuranceRequirement,
            { id: 'waived', label: 'Waived item', progressState: 'waived' },
            { id: 'retired', label: 'Retired item', lifecycleState: 'retired' },
          ],
        },
      ],
    }),
  );
  assert.match(input(html, 'recipientEmail'), /value="avery@example\.test"/);
  assert.match(html, /Insurance card/);
  assert.doesNotMatch(html, /Waived item|Retired item/);
  assert.equal(input(html, 'sourceDocumentVersionId'), '', 'only signature requests need a file');
});

test('existing evidence must be reviewed, current and the right type', () => {
  const requirement = { ...insuranceRequirement };
  const documents = [
    insuranceCard,
    { ...insuranceCard, id: 'archived', archivedAt: '2026-10-01' },
    { ...insuranceCard, id: 'consent', documentTypeId: 'type-consent' },
    {
      ...insuranceCard,
      id: 'unreviewed',
      currentVersion: { id: 'version-unreviewed', status: 'available' },
    },
  ];
  const evidence = (reviewRequired?: boolean) =>
    options(
      form(
        {
          kind: 'evidence',
          patientId: patient.id,
          requirement: { ...requirement, reviewRequired },
        },
        snapshot({ documents }),
      ),
      'documentVersionId',
    );
  assert.deepEqual(evidence(), ['', 'version-1']);
  assert.deepEqual(evidence(false), ['', 'version-1', 'version-unreviewed']);
});

test('preparing a template asks for its published fields but not for signatures', () => {
  const fields = [
    { key: 'agree', label: 'I agree', type: 'checkbox', required: true },
    { key: 'pharmacy', label: 'Pharmacy', type: 'select', options: ['Main', 'Second'] },
    { key: 'notes', label: 'Notes', type: 'textarea' },
    { key: 'sign', label: 'Sign here', type: 'typed_signature' },
  ];
  const template = {
    id: 'template-1',
    name: 'Consent',
    documentTypeId: 'type-insurance',
    publishedVersionId: 'published',
    versions: [
      { id: 'published', fields },
      { id: 'draft', fields: [{ key: 'draft', label: 'Draft only', type: 'text' }] },
    ],
  };
  const prepare = form({ kind: 'prepare', template });
  assert.match(prepare, /I agree/);
  assert.deepEqual(options(prepare, 'answer_pharmacy'), ['', 'Main', 'Second']);
  assert.match(input(prepare, 'answer_notes'), /^<textarea/);
  assert.doesNotMatch(prepare, /Sign here|Draft only/);

  const edit = form({
    kind: 'template',
    template: { ...template, versions: [template.versions[0]] },
  });
  assert.match(input(edit, 'title'), /value="Consent"/);
  assert.match(edit, /value="Sign here"/);
  assert.match(edit, /Main\nSecond/);
});

test('only open requests can be reminded, reissued or cancelled, and only by staff who can send', () => {
  const request = (status: string): WorkflowRequest => ({
    id: status,
    patientId: patient.id,
    status,
    purpose: 'collection',
    dueAt: '2026-10-20T21:00:00Z',
  });
  const cards = (requests: WorkflowRequest[], canSend = true) =>
    renderToStaticMarkup(
      createElement(RequestCards, {
        requests,
        zone: 'America/New_York',
        canSend,
        busy: false,
        onAction() {},
        onCancel() {},
      }),
    );
  assert.equal(cards([request('open')]).match(/<button/g)?.length, 3);
  assert.doesNotMatch(cards([request('open')], false), /<button/);
  assert.doesNotMatch(cards([request('completed')]), /<button/);
  assert.match(cards([]), /wf-empty/);
});

test('readiness counts waived requirements as done and puts reviews ahead of other states', () => {
  const strip = (readiness: NonNullable<typeof visit.readiness>) =>
    renderToStaticMarkup(createElement(ReadinessStrip, { appointment: { ...visit, readiness } }));
  const html = strip({ requiredCount: 3, satisfiedCount: 1, waivedCount: 1, state: 'missing' });
  assert.match(html, /2[^<]*3/);
  assert.match(strip({ needsReviewCount: 1, missingCount: 0 }), /data-state="needs_review"/);
  assert.match(
    strip({ needsReviewCount: 1, missingCount: 1, state: 'missing' }),
    /data-state="missing"/,
  );
});

test('request buttons send the matching command for that request', () => {
  const request: WorkflowRequest = { id: 'request-1', patientId: patient.id, status: 'open' };
  const sent: unknown[] = [];
  const props = {
    requests: [request],
    zone: 'America/New_York',
    canSend: true,
    busy: false,
    onAction: (path: string, body: unknown, record: WorkflowRequest) =>
      sent.push([path, body, record.id]),
    onCancel: (record: WorkflowRequest) => sent.push(['cancel', record.id]),
  };
  press(RequestCards, props, 'Send Reminder');
  press(RequestCards, props, 'Reissue Link');
  press(RequestCards, props, 'Cancel Request');
  assert.deepEqual(sent, [
    ['requests/request-1/reminders', {}, 'request-1'],
    ['requests/request-1/reissue', { reasonCode: 'staff_reissue' }, 'request-1'],
    ['cancel', 'request-1'],
  ]);
  assert.throws(() => press(RequestCards, { ...props, busy: true }, 'Send Reminder'));
});

test('load more asks for its own collection', () => {
  const loaded: string[] = [];
  press(
    WorkflowMoreButton,
    {
      label: 'More documents',
      disabled: false,
      collection: 'documents',
      onLoad: (collection: string) => loaded.push(collection),
    },
    'More documents',
  );
  assert.deepEqual(loaded, ['documents']);
});
