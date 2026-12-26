import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DocumentList } from '../src/components/workflow/workspace/DocumentList';
import { DocumentsView } from '../src/components/workflow/workspace/DocumentsView';
import { PatientProfile } from '../src/components/workflow/workspace/PatientProfile';
import { PatientsView } from '../src/components/workflow/workspace/PatientsView';
import { TemplatesView } from '../src/components/workflow/workspace/TemplatesView';
import { VisitDetails } from '../src/components/workflow/workspace/VisitDetails';
import { WorkItemList } from '../src/components/workflow/workspace/WorkItemList';
import { WorkspaceHeader } from '../src/components/workflow/workspace/WorkspaceHeader';
import type { OpenModal } from '../src/components/workflow/workspace/workspace-model';
import type { WorkspaceView } from '../src/lib/api/practice';
import type { WorkflowActivity, WorkflowAppointment } from '../src/lib/api/workflow';
import {
  adapter,
  fullAccess,
  insuranceCard,
  patient,
  press,
  readOnly,
  snapshot,
  visit,
} from './workflow-fixtures';

const noAction = () => {};
const html = (node: ReactNode) => renderToStaticMarkup(node);

test('every page has its own title, and only permitted actions are offered', () => {
  const header = (view: WorkspaceView, can = fullAccess, selected?: typeof patient) =>
    html(
      createElement(WorkspaceHeader, {
        view,
        patient: selected,
        can,
        onNewPatient: noAction,
        onBook: noAction,
      }),
    );
  const views: WorkspaceView[] = [
    'Today',
    'Schedule',
    'Notifications',
    'Patients',
    'Documents',
    'Templates',
    'Communications',
    'Insurance',
    'Manager',
  ];
  const titles = views.map((view) => header(view).match(/<h1>(.*?)<\/h1>/)?.[1]);
  assert.equal(new Set(titles).size, views.length);
  assert.ok(titles.every((title) => title && !title.includes('workflow.')));
  assert.match(header('Patients', fullAccess, patient), /<h1>Avery Example<\/h1>/);
  assert.match(header('Today'), /New Patient.*Book Appointment/);
  assert.doesNotMatch(header('Today', readOnly), /<button/);
});

test('visit details offer only the next steps for the current status', () => {
  const details = (appointment: WorkflowAppointment, can = fullAccess) =>
    html(createElement(VisitDetails, { ...visitProps, appointment, can }));
  const statuses = (markup: string) =>
    [...markup.matchAll(/<option value="([^"]*)"/g)].map((match) => match[1]);

  assert.deepEqual(statuses(details(visit)), ['scheduled', 'confirmed', 'checked_in', 'no_show']);
  assert.match(details(visit), /Cancel Appointment/);
  const inProgress = details({ ...visit, status: 'in_progress' });
  assert.deepEqual(statuses(inProgress), ['in_progress', 'completed']);
  assert.doesNotMatch(inProgress, /Cancel Appointment/);
  assert.doesNotMatch(details({ ...visit, status: 'completed' }), /<select|Edit Appointment/);

  const viewer = details(visit, readOnly);
  assert.doesNotMatch(viewer, /<select|Edit Appointment|Update Checklist/);
  assert.match(viewer, /Insurance card.*Actions/, 'staff who can read documents can open them');
});

const opened: OpenModal[] = [];
const visitProps = {
  appointment: visit,
  patients: [patient],
  zone: 'America/New_York',
  inSchedule: false,
  busy: false,
  can: fullAccess,
  onClose: noAction,
  onOpenRequirement: noAction,
  onOpenPatient: noAction,
  onOpenModal: (modal: OpenModal) => opened.push(modal),
  onStatusChange: noAction,
};
test('visit buttons open the matching form for that visit', () => {
  opened.length = 0;
  press(VisitDetails, visitProps, 'Update Checklist');
  press(VisitDetails, visitProps, 'Edit Appointment');
  press(VisitDetails, { ...visitProps, inSchedule: true }, 'Reschedule');
  press(VisitDetails, visitProps, 'Cancel Appointment');
  assert.deepEqual(
    opened.map((modal) => [modal.kind, modal.appointment?.id]),
    [
      ['reconcile', visit.id],
      ['booking', visit.id],
      ['booking', visit.id],
      ['cancel', visit.id],
    ],
  );
});

test('the work list hides finished work and lets staff take or release their own', () => {
  const assigned: unknown[] = [];
  const work = { id: 'work-1', kind: 'document_review', title: 'Check card', state: 'open' };
  const props = {
    snapshot: snapshot({
      workItems: [
        work,
        { ...work, id: 'done', title: 'Finished', state: 'completed' },
        { ...work, id: 'dropped', title: 'Dropped', state: 'cancelled' },
      ],
    }),
    currentUserId: 'user-1',
    busy: false,
    can: fullAccess,
    onOpen: noAction,
    onAssign: (item: { id: string }, assignee: string | null) => assigned.push([item.id, assignee]),
    more: null,
  };
  const list = html(createElement(WorkItemList, props));
  assert.match(list, /Check card/);
  assert.doesNotMatch(list, /Finished|Dropped/);
  press(WorkItemList, props, 'Assign To Me');
  const mine = snapshot({ workItems: [{ ...work, assigneeUserId: 'user-1' }] });
  press(WorkItemList, { ...props, snapshot: mine }, 'Remove My Assignment');
  assert.deepEqual(assigned, [
    ['work-1', 'user-1'],
    ['work-1', null],
  ]);
  assert.doesNotMatch(html(createElement(WorkItemList, { ...props, can: readOnly })), /Assign/);
  assert.match(html(createElement(WorkItemList, { ...props, snapshot: snapshot() })), /wf-empty/);
});

test('patient search matches names and contact details, then gives way to the profile', () => {
  const second = {
    ...patient,
    id: 'patient-2',
    firstName: 'Blair',
    email: null,
    phone: '555-0100',
  };
  const list = (search: string, profile: ReactNode = null) =>
    html(
      createElement(PatientsView, {
        patients: [patient, second],
        search,
        profile,
        onSearch: noAction,
        onSelect: noAction,
        onShowAll: noAction,
        more: null,
      }),
    );
  assert.match(list(''), /Avery Example.*Blair Example/);
  assert.doesNotMatch(list('AVERY@example'), /Blair/);
  assert.doesNotMatch(list('0100'), /Avery/);
  assert.match(list('nobody'), /No Patients Found/);
  const profile = list('', createElement('p', null, 'Profile'));
  assert.match(profile, /All Patients.*<p>Profile<\/p>/);
  assert.doesNotMatch(profile, /Blair/);
});

const profileProps = {
  patient,
  snapshot: snapshot(),
  adapter,
  tab: 'Readiness',
  filter: 'all',
  activity: [] as WorkflowActivity[],
  busy: false,
  can: fullAccess,
  documentList: createElement('p', null, 'Document list'),
  onTab: noAction,
  onFilter: noAction,
  onOpenModal: (modal: OpenModal) => opened.push(modal),
  onOpenRequirement: noAction,
  onRequestAction: noAction,
  onChanged: noAction,
};
test('a patient profile shows one section at a time and only that patient’s records', () => {
  const profile = (changes: Partial<typeof profileProps>) =>
    html(createElement(PatientProfile, { ...profileProps, ...changes }));
  const others = snapshot({
    appointments: [
      visit,
      { ...visit, id: 'other', patientId: 'patient-2', reason: 'Someone else' },
      { ...visit, id: 'old', status: 'completed', reason: 'Finished visit' },
    ],
    requests: [
      { id: 'mine', patientId: patient.id, status: 'open', purpose: 'collection' },
      { id: 'theirs', patientId: 'patient-2', status: 'open', purpose: 'collection' },
    ],
  });
  const readiness = profile({ snapshot: others });
  assert.match(readiness, /Annual visit/);
  assert.doesNotMatch(readiness, /Someone else|Finished visit|Document list/);
  assert.match(profile({ snapshot: snapshot({ appointments: [] }) }), /wf-empty/);
  assert.match(profile({ tab: 'Documents' }), /Active Documents.*Document list/);
  const requests = profile({ tab: 'Requests', snapshot: others });
  assert.equal(requests.match(/Send Reminder/g)?.length, 1);
  const activity = [
    { id: 'event', action: 'patients.update', actorLabel: 'Front desk', summary: 'Phone changed' },
  ];
  assert.match(profile({ tab: 'Activity', activity }), /Phone changed.*Front desk/);
});

test('profile actions and the activity section follow permissions', () => {
  const viewer = html(createElement(PatientProfile, { ...profileProps, can: readOnly }));
  assert.doesNotMatch(viewer, /Edit Contact|Upload Document|Request Documents|>Activity</);
  opened.length = 0;
  press(PatientProfile, profileProps, 'Edit Contact');
  press(PatientProfile, profileProps, 'Upload Document');
  press(PatientProfile, profileProps, 'Request Documents');
  assert.deepEqual(opened, [
    { kind: 'patient', patient },
    { kind: 'upload', patientId: patient.id },
    { kind: 'request', patientId: patient.id },
  ]);
});

test('the document list shows whose file it is and where its review stands', () => {
  const documents = [
    insuranceCard,
    { ...insuranceCard, id: 'rejected', currentVersion: null, reviewStatus: 'rejected' },
  ];
  const list = html(
    createElement(DocumentList, { documents, patients: [patient], onOpen: noAction }),
  );
  assert.match(list, /Insurance card front.*Avery Example · card\.png/);
  assert.match(list, /data-tone="success"/);
  assert.match(list, /data-tone="attention"/);
  assert.match(
    html(createElement(DocumentList, { documents: [], patients: [], onOpen: noAction })),
    /wf-empty/,
  );
});

test('the documents page filters its list and offers uploads only to staff who can upload', () => {
  const filters: string[] = [];
  const props = {
    search: '',
    filter: 'review',
    can: fullAccess,
    onSearch: noAction,
    onFilter: (value: string) => filters.push(value),
    onUpload: () => filters.push('upload'),
    children: 'Records',
  };
  press(DocumentsView, props, 'Archived');
  press(DocumentsView, props, 'Needs Review');
  assert.deepEqual(filters, ['archived', 'review']);
  const page = html(createElement(DocumentsView, props));
  assert.match(page, /aria-pressed="true">Needs Review/);
  const viewer = html(createElement(DocumentsView, { ...props, can: readOnly }));
  assert.doesNotMatch(viewer, /wf-primary/);
  assert.match(viewer, /Records/);
});

test('staff can open templates, but only administrators can create or configure them', () => {
  const chosen: string[] = [];
  const props = {
    snapshot: snapshot({
      templates: [
        { id: 'live', name: 'Consent', documentTypeId: 'type-insurance', publishedVersionId: 'v' },
        { id: 'draft', name: 'Intake', publishedVersionId: null },
      ],
    }),
    adapter,
    can: readOnly,
    onChanged: noAction,
    onNewTemplate: () => chosen.push('new template'),
    onOpenStudio: () => chosen.push('studio'),
    onOpenTemplate: (id: string) => chosen.push(id),
    moreButton: (collection: string) => createElement('i', null, collection),
  };
  const viewer = html(createElement(TemplatesView, props));
  assert.match(viewer, /Published.*Consent.*Draft.*Intake/);
  assert.doesNotMatch(viewer, /New Template|New Form/);
  assert.match(viewer, /<i>providers<\/i><i>visitTypes<\/i><i>documentTypes<\/i>/);
  press(TemplatesView, { ...props, can: fullAccess }, '＋ New Template');
  press(TemplatesView, { ...props, can: fullAccess }, '＋ New Form');
  assert.deepEqual(chosen, ['new template', 'studio']);
  assert.match(html(createElement(TemplatesView, { ...props, snapshot: snapshot() })), /wf-empty/);
});
