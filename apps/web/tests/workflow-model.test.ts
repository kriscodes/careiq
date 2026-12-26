import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkspaceView } from '../src/lib/api/practice';
import {
  docVersion,
  documentState,
  localInput,
  permitsView,
} from '../src/components/workflow/workspace/workspace-model';
import { insuranceCard } from './workflow-fixtures';

test('each page needs its own read permission, and none opens without permissions', () => {
  const needs: Record<WorkspaceView, string[]> = {
    Today: ['appointmentsRead'],
    Schedule: ['appointmentsRead'],
    Notifications: ['appointmentsRead'],
    Patients: ['patientsRead'],
    Documents: ['documentsRead'],
    Templates: ['documentsRead'],
    Communications: ['patientsRead', 'documentsRead'],
    Insurance: ['patientsRead', 'appointmentsRead'],
    Manager: ['workManage', 'patientsRead', 'appointmentsRead'],
  };
  for (const [view, permissions] of Object.entries(needs) as [WorkspaceView, string[]][]) {
    const granted = Object.fromEntries(permissions.map((name) => [name, true]));
    assert.equal(permitsView(view, granted), true, view);
    assert.equal(permitsView(view, undefined), false, `${view} without permissions`);
    for (const missing of permissions) {
      assert.equal(
        permitsView(view, { ...granted, [missing]: false }),
        false,
        `${view} without ${missing}`,
      );
    }
  }
  assert.equal(permitsView('Templates', { configurationManage: true }), true);
});

test('staff act on the pending version unless an exact version is named', () => {
  const pending = { id: 'version-2', status: 'available' };
  const replaced = { ...insuranceCard, candidateVersion: pending };
  assert.equal(docVersion(insuranceCard)?.id, 'version-1');
  assert.equal(docVersion(replaced)?.id, 'version-2');
  assert.equal(docVersion(replaced, 'version-1')?.id, 'version-1');
  assert.equal(docVersion(replaced, 'version-9'), undefined);
  assert.equal(
    docVersion({ id: 'd', patientId: 'p', versions: [{ id: 'old' }, { id: 'new' }] })?.id,
    'new',
  );
});

test('a document shows archived first, then its review, then its processing status', () => {
  assert.equal(documentState({ ...insuranceCard, archivedAt: '2026-10-01' }), 'archived');
  assert.equal(documentState(insuranceCard), 'accepted');
  assert.equal(
    documentState({ ...insuranceCard, currentVersion: { id: 'v', status: 'quarantined' } }),
    'quarantined',
  );
  assert.equal(documentState({ id: 'd', patientId: 'p' }), 'processing');
});

test('date inputs use the location time zone across a daylight-saving change', () => {
  assert.equal(localInput('2026-10-16T14:00:00Z', 'America/New_York'), '2026-10-16T10:00');
  assert.equal(localInput('2026-12-16T14:00:00Z', 'America/New_York'), '2026-12-16T09:00');
  assert.equal(localInput('2026-10-16T04:00:00Z', 'America/New_York'), '2026-10-16T00:00');
});
