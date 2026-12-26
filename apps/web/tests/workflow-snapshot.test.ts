import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addPage,
  addPatientDetail,
  addVersions,
  replaceDocument,
} from '../src/components/workflow/workspace/snapshot-updates';
import { insuranceCard, patient, snapshot, visit } from './workflow-fixtures';

const ids = (records: { id: string }[] = []) => records.map((record) => record.id);
const lastPage = { hasMore: false, nextCursor: null };

test('loading more adds new records once and remembers where the list ends', () => {
  const data = [
    { ...patient, firstName: 'Older copy' },
    { ...patient, id: 'patient-2' },
  ];
  const next = addPage(snapshot(), 'patients', { data, pagination: lastPage });
  assert.deepEqual(ids(next.patients), ['patient-1', 'patient-2']);
  assert.equal(next.patients[0].firstName, 'Avery', 'the loaded record stays');
  assert.deepEqual(next.pagination?.patients, lastPage);
});

test('earlier versions are added only to the chosen record', () => {
  const documents = [
    { ...insuranceCard, versions: [insuranceCard.currentVersion!] },
    { ...insuranceCard, id: 'document-2' },
  ];
  const page = { data: [{ id: 'version-1' }, { id: 'version-0' }], pagination: lastPage };
  const next = addVersions(snapshot({ documents }), 'documentVersions', insuranceCard.id, page);
  assert.deepEqual(ids(next.documents[0].versions), ['version-1', 'version-0']);
  assert.ok(!ids(next.documents[1].versions).includes('version-0'));
  assert.deepEqual(next.relatedPagination?.documentVersions?.[insuranceCard.id], lastPage);

  const templates = [{ id: 'template-1', name: 'Consent' }];
  const forTemplate = addVersions(snapshot({ templates }), 'templateVersions', 'template-1', page);
  assert.deepEqual(ids(forTemplate.templates[0].versions), ['version-1', 'version-0']);
});

test('opening a patient replaces older copies and keeps everyone else’s records', () => {
  const other = { ...visit, id: 'visit-2', patientId: 'patient-2' };
  const next = addPatientDetail(snapshot({ appointments: [visit, other] }), {
    ...patient,
    phone: '555-0100',
    appointments: [{ ...visit, status: 'confirmed' }],
    requests: [
      { id: 'request-1', patientId: patient.id, state: 'open' } as never,
      { id: 'request-2', patientId: patient.id } as never,
    ],
  });
  assert.equal(next.patients.length, 1);
  assert.equal(next.patients[0].phone, '555-0100');
  assert.deepEqual(next.appointments.map((item) => [item.id, item.status]).sort(), [
    ['visit-1', 'confirmed'],
    ['visit-2', 'scheduled'],
  ]);
  assert.deepEqual(ids(next.documents), [insuranceCard.id], 'documents were not in the reply');
  assert.deepEqual(
    next.requests.map((request) => request.status),
    ['open', 'open'],
  );
});

test('a refreshed document replaces the loaded copy', () => {
  const next = replaceDocument(snapshot(), { ...insuranceCard, title: 'New title' });
  assert.deepEqual(
    next.documents.map((document) => document.title),
    ['New title'],
  );
});
