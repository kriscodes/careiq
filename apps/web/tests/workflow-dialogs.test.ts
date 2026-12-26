import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DocumentDialog } from '../src/components/workflow/workspace/DocumentDialog';
import { RequirementActionsDialog } from '../src/components/workflow/workspace/RequirementActionsDialog';
import { TemplateDialog } from '../src/components/workflow/workspace/TemplateDialog';
import {
  requirementDocument,
  type OpenModal,
} from '../src/components/workflow/workspace/workspace-model';
import type { Requirement, WorkflowDocument } from '../src/lib/api/workflow';
import {
  fullAccess,
  insuranceCard,
  insuranceRequirement,
  patient,
  press,
  readOnly,
  snapshot,
  visit,
} from './workflow-fixtures';

const noAction = () => {};
const received: Requirement = {
  ...insuranceRequirement,
  progressState: 'needs_review',
  candidateDocumentId: insuranceCard.id,
  candidateVersionId: 'version-1',
};

test('a requirement leads to its linked document and never to another patient’s', () => {
  const find = (requirement: Requirement, documents: WorkflowDocument[], preview = false) =>
    requirementDocument({ appointment: visit, requirement }, documents, preview);

  assert.equal(find(received, [insuranceCard]).document?.id, insuranceCard.id);
  assert.equal(find(received, [insuranceCard]).versionId, 'version-1');
  assert.equal(find(received, [{ ...insuranceCard, patientId: 'patient-2' }]).document, undefined);
  assert.equal(find(received, [{ ...insuranceCard, documentTypeId: 'x' }]).document, undefined);

  const accepted = {
    ...received,
    progressState: 'satisfied',
    selectedEvidence: { documentId: 'document-9', documentVersionId: 'version-9' },
  };
  const target = find(accepted, [insuranceCard]);
  assert.deepEqual(
    [target.document, target.documentId, target.versionId],
    [undefined, 'document-9', 'version-9'],
    'accepted evidence wins over a newer candidate',
  );
  assert.equal(find(insuranceRequirement, [insuranceCard]).document, undefined);
  assert.equal(find(insuranceRequirement, [insuranceCard], true).document?.id, insuranceCard.id);
});

const calls: unknown[] = [];
const requirementProps = {
  context: { appointment: visit, requirement: received },
  snapshot: snapshot(),
  loading: false,
  error: '',
  secureFileUrl: '',
  busy: false,
  can: fullAccess,
  onClose: () => calls.push('close'),
  onOpenModal: (modal: OpenModal) => calls.push(modal),
  onViewDocument: (document: WorkflowDocument) =>
    calls.push(['view', document.candidateVersion?.id]),
  onOpenHistory: (id: string) => calls.push(['history', id]),
  onOpenPatientTab: (id: string, tab: string) => calls.push([id, tab]),
};
const requirementDialog = (changes: Partial<typeof requirementProps>) =>
  renderToStaticMarkup(
    createElement(RequirementActionsDialog, { ...requirementProps, ...changes }),
  );
const withRequirement = (changes: Partial<Requirement>) => ({
  context: { appointment: visit, requirement: { ...received, ...changes } },
});

test('a received document can be reviewed, viewed or replaced for that visit', () => {
  calls.length = 0;
  press(RequirementActionsDialog, requirementProps, 'Review Received Document');
  press(RequirementActionsDialog, requirementProps, 'View Received Document');
  press(RequirementActionsDialog, requirementProps, 'Upload A Replacement');
  const linked = { appointment: visit, requirement: received };
  assert.deepEqual(calls, [
    { kind: 'review', document: insuranceCard, versionId: 'version-1', ...linked },
    ['view', 'version-1'],
    { kind: 'upload', patientId: patient.id, document: insuranceCard, ...linked },
  ]);
});

test('an older version cannot be reviewed; staff are sent to its history instead', () => {
  const documents = [{ ...insuranceCard, currentVersionId: 'version-2' }];
  const props = { ...requirementProps, snapshot: snapshot({ documents }) };
  assert.doesNotMatch(requirementDialog(props), /Review Received Document/);
  calls.length = 0;
  press(RequirementActionsDialog, props, 'Open Version History');
  assert.deepEqual(calls, [['history', insuranceCard.id]]);
});

test('an open request is shown instead of sending the patient a second one', () => {
  calls.length = 0;
  press(RequirementActionsDialog, requirementProps, 'Request From Patient');
  const requests = [
    {
      id: 'request-1',
      patientId: patient.id,
      status: 'open',
      items: [{ requirementId: received.id }],
    },
  ];
  const requested = { ...requirementProps, snapshot: snapshot({ requests }) };
  press(RequirementActionsDialog, requested, 'View Open Patient Request');
  assert.equal((calls[0] as OpenModal).kind, 'request');
  assert.deepEqual(calls[1], [patient.id, 'Requests']);
});

test('waived, retired and finished requirements offer no document changes', () => {
  const changes = /Upload A|Request From|Use An Existing|Review Received/;
  const waived = requirementDialog(withRequirement({ lifecycleState: 'waived' }));
  assert.doesNotMatch(waived, changes);
  assert.match(waived, /Revoke Waiver/);
  for (const closed of [
    withRequirement({ lifecycleState: 'retired' }),
    { context: { appointment: { ...visit, status: 'completed' }, requirement: received } },
  ]) {
    assert.doesNotMatch(requirementDialog(closed), changes);
    assert.doesNotMatch(requirementDialog(closed), /Waive|Revoke/);
  }
  assert.doesNotMatch(requirementDialog({ can: readOnly }), /Upload|Request From|Waive|Review Re/);
});

test('a requirement without a document opens the patient’s documents', () => {
  calls.length = 0;
  const empty = {
    ...requirementProps,
    context: { appointment: visit, requirement: insuranceRequirement },
  };
  press(RequirementActionsDialog, empty, 'Open Patient Documents');
  press(RequirementActionsDialog, empty, 'Use An Existing Document');
  press(RequirementActionsDialog, empty, 'Waive Requirement');
  assert.deepEqual(calls[0], [patient.id, 'Documents']);
  assert.deepEqual(
    calls.slice(1).map((modal) => (modal as OpenModal).kind),
    ['evidence', 'waiver'],
  );
});

const documentProps = {
  document: insuranceCard,
  snapshot: snapshot(),
  error: '',
  secureFileUrl: '',
  busy: false,
  pageBusy: '',
  can: fullAccess,
  onClose: noAction,
  onOpenModal: (modal: OpenModal) => calls.push(modal),
  onViewDocument: (document: WorkflowDocument) => calls.push(['view', document.id]),
  onMakeCurrent: (versionId: string) => calls.push(['current', versionId]),
  onLoadHistory: () => calls.push('history'),
};
test('a document review starts from the patient’s next open visit that needs it', () => {
  calls.length = 0;
  const later = { ...visit, id: 'later', scheduledAt: '2026-11-01T14:00:00Z' };
  const cancelled = {
    ...visit,
    id: 'cancelled',
    status: 'cancelled',
    scheduledAt: '2026-10-01T14:00:00Z',
  };
  const props = {
    ...documentProps,
    snapshot: snapshot({ appointments: [later, cancelled, visit] }),
  };
  press(DocumentDialog, props, 'Review This Version');
  press(DocumentDialog, props, 'Upload Replacement');
  press(DocumentDialog, props, 'Archive Document');
  assert.deepEqual(calls, [
    { kind: 'review', document: insuranceCard, appointment: visit },
    { kind: 'upload', patientId: patient.id, document: insuranceCard },
    { kind: 'archive', document: insuranceCard },
  ]);
});

test('a file cannot be opened or reviewed until safety checks finish', () => {
  for (const status of ['processing', 'quarantined', 'reserved']) {
    const document = { ...insuranceCard, currentVersion: { id: 'version-1', status } };
    for (const label of ['Prepare Secure View', 'Review This Version']) {
      assert.throws(() => press(DocumentDialog, { ...documentProps, document }, label), status);
    }
  }
});

test('version history lets staff restore an earlier safe version, except when archived', () => {
  calls.length = 0;
  const document = {
    ...insuranceCard,
    versions: [
      { id: 'version-0', versionNumber: 0, status: 'available' },
      insuranceCard.currentVersion!,
      { id: 'version-2', versionNumber: 2, status: 'quarantined' },
    ],
  };
  const records = snapshot({
    relatedPagination: { documentVersions: { [document.id]: { hasMore: true, nextCursor: 'n' } } },
  });
  const props = { ...documentProps, document, snapshot: records };
  press(DocumentDialog, props, 'Make Current');
  press(DocumentDialog, props, 'Load Earlier Versions');
  assert.deepEqual(calls, [['current', 'version-0'], 'history']);

  const archived = renderToStaticMarkup(
    createElement(DocumentDialog, {
      ...props,
      document: { ...document, archivedAt: '2026-10-01' },
    }),
  );
  assert.match(archived, /Restore Document/);
  assert.doesNotMatch(archived, /Make Current|Review This|Upload Replacement/);
  const viewer = renderToStaticMarkup(createElement(DocumentDialog, { ...props, can: readOnly }));
  assert.doesNotMatch(viewer, /Make Current|Review This|Upload Replacement|Archive Document/);
});

test('older templates open a form and newer ones open the form builder', () => {
  const actions: unknown[] = [];
  const template = {
    id: 'template-1',
    name: 'Consent',
    publishedVersionId: 'published',
    versions: [
      { id: 'published', versionNumber: 1, state: 'published', content: 'Published text' },
      { id: 'draft', versionNumber: 2, state: 'draft', content: 'Draft text' },
    ],
  };
  const props = {
    template,
    snapshot: snapshot(),
    error: '',
    busy: false,
    pageBusy: '',
    can: fullAccess,
    onClose: noAction,
    onOpenModal: (modal: OpenModal) => actions.push(modal.kind),
    onOpenStudio: (tab?: string) => actions.push(`studio ${tab ?? 'default'}`),
    onPublish: (version: { id: string }) => actions.push(`publish ${version.id}`),
    onLoadHistory: noAction,
  };
  press(TemplateDialog, props, 'Publish This Version');
  press(TemplateDialog, props, 'Create New Draft');
  press(TemplateDialog, props, 'Prepare For Patient');
  const versions = template.versions.map((version) => ({ ...version, schemaVersion: 2 }));
  const guided = { ...props, template: { ...template, versions } };
  press(TemplateDialog, guided, 'Create New Draft');
  press(TemplateDialog, guided, 'Prepare For Patient');
  assert.deepEqual(actions, [
    'publish draft',
    'template',
    'prepare',
    'studio default',
    'studio signing',
  ]);
  const unpublished = { ...props, template: { ...template, publishedVersionId: null } };
  assert.throws(() => press(TemplateDialog, unpublished, 'Prepare For Patient'));
  const viewer = renderToStaticMarkup(createElement(TemplateDialog, { ...props, can: readOnly }));
  assert.doesNotMatch(viewer, /Publish This|Create New Draft|Prepare For/);
});
