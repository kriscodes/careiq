import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isolatedTestDatabaseUrl } from './local-test-database.js';
import { WorkflowError } from '../src/workflow/policy.js';

const url = isolatedTestDatabaseUrl();
const failsWith = (code: string) => (error: unknown) =>
  error instanceof WorkflowError && error.code === code;

test(
  'staff commands enforce state, revision and follow-up rules under restricted runtime',
  { skip: !url },
  async (context) => {
    const admin = new Pool({ connectionString: url, ssl: false });
    const role = 'careiq_commands_test_' + randomBytes(6).toString('hex');
    const password = randomBytes(24).toString('hex');
    const practiceId = randomUUID();
    const locationId = randomUUID();
    const userId = 'synthetic_commands_' + randomUUID();
    const membershipId = 'membership_' + randomUUID();
    const tenant = { practiceId, locationId, userId, membershipId, orgId: 'org_' + practiceId };
    const storage = await mkdtemp(join(tmpdir(), 'careiq-commands-'));
    const previous = {
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_SSL_MODE: process.env.DATABASE_SSL_MODE,
      CAREIQ_PRIVATE_STORAGE_DIR: process.env.CAREIQ_PRIVATE_STORAGE_DIR,
    };
    let runtimePool: Pool | undefined;
    try {
      await admin.query(
        `CREATE ROLE ${role} LOGIN PASSWORD '${password}' INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
      );
      await admin.query(`GRANT careiq_clinical_runtime TO ${role}`);
      await admin.query(
        "INSERT INTO practices(id,clerk_org_id,name,authorization_mode,status) VALUES($1,$2,'Synthetic commands','location','active')",
        [practiceId, tenant.orgId],
      );
      await admin.query(
        "INSERT INTO locations(id,practice_id,name,time_zone) VALUES($1,$2,'Synthetic clinic','America/Los_Angeles')",
        [locationId, practiceId],
      );
      await admin.query(
        "INSERT INTO practice_member_access(practice_id,user_id,membership_id,status) VALUES($1,$2,$3,'active')",
        [practiceId, userId, membershipId],
      );
      await admin.query(
        'INSERT INTO location_assignments(practice_id,user_id,location_id,active,granted_by) VALUES($1,$2,$3,true,$2)',
        [practiceId, userId, locationId],
      );
      const runtimeUrl = new URL(url!);
      runtimeUrl.username = role;
      runtimeUrl.password = password;
      process.env.DATABASE_URL = runtimeUrl.href;
      process.env.DATABASE_SSL_MODE = 'disable';
      process.env.CAREIQ_PRIVATE_STORAGE_DIR = storage;
      const service = await import('../src/services/workflow.service.js');
      ({ pool: runtimePool } = await import('../src/db/client.js'));

      const run = (action: string, target: string, body: unknown, expectedRevision?: number) =>
        service.execute(tenant, action, target, body, {
          requestId: randomUUID(),
          idempotencyKey: randomUUID(),
          expectedRevision,
        });
      const record = async (table: string, id: string) =>
        (await admin.query(`SELECT * FROM ${table} WHERE id=$1`, [id])).rows[0];
      const revisionOf = async (table: string, id: string) =>
        Number((await record(table, id)).revision);
      const openWork = async (column: string, id: string) =>
        (
          await admin.query(
            `SELECT * FROM work_items WHERE ${column}=$1 AND state IN ('open','in_progress') ORDER BY kind`,
            [id],
          )
        ).rows;

      const patientId = (
        await run('patients.create', '', {
          firstName: 'Synthetic',
          lastName: 'Patient',
          email: 'patient@example.test',
          dateOfBirth: '1990-01-02',
        })
      ).id as string;
      const providerId = (await run('providers.create', '', { displayName: 'Synthetic provider' }))
        .id as string;
      const visitTypeId = (
        await run('visit-types.create', '', {
          code: 'checkup',
          name: 'Synthetic checkup',
          defaultDurationMinutes: 30,
        })
      ).id as string;
      const documentTypeId = (
        await run('document-types.create', '', { code: 'consent', name: 'Synthetic consent' })
      ).id as string;
      await run(
        'providers.availability',
        providerId,
        {
          rules: [
            {
              isoWeekday: 1,
              startsAtLocal: '08:00',
              endsAtLocal: '18:00',
              effectiveFrom: '2026-01-01',
            },
          ],
          exceptions: [
            {
              startsAt: '2027-01-04T12:00:00-08:00',
              endsAt: '2027-01-04T13:00:00-08:00',
              kind: 'unavailable',
              reasonCode: 'lunch',
            },
          ],
        },
        1,
      );
      await run('rules.publication', '', {
        title: 'Synthetic rules',
        rules: [{ documentTypeId, required: true, reviewRequired: true, reusePolicy: 'none' }],
      });
      const book = async (hour: string) => {
        const id = (
          await run('appointments.create', '', {
            patientId,
            providerId,
            visitTypeId,
            scheduledAt: `2027-01-04T${hour}:00:00-08:00`,
            endsAt: `2027-01-04T${hour}:30:00-08:00`,
          })
        ).id as string;
        const requirement = (
          await admin.query('SELECT id FROM visit_requirements WHERE appointment_id=$1', [id])
        ).rows[0].id as string;
        return { id, requirement };
      };
      const collectionRequest = (appointmentId: string, requirementId: string) =>
        run('requests.create', patientId, {
          patientId,
          appointmentId,
          purpose: 'collection',
          items: [{ requirementId }],
          recipient: { name: 'Synthetic Patient', channel: 'local_review' },
        });

      await context.test(
        'unknown commands are refused, including object prototype names',
        async () => {
          for (const action of ['patients.unknown', 'constructor', 'toString']) {
            await assert.rejects(run(action, patientId, {}), failsWith('UNKNOWN_COMMAND'));
          }
        },
      );

      await context.test('patients validate email and can be archived and restored', async () => {
        await assert.rejects(
          run('patients.update', patientId, { email: 'not-an-email' }, 1),
          failsWith('INVALID_EMAIL'),
        );
        await assert.rejects(
          run('patients.update', patientId, { archived: 'yes' }, 1),
          failsWith('INVALID_ARCHIVE_FLAG'),
        );
        await run('patients.update', patientId, { archived: true }, 1);
        assert.ok((await record('patients', patientId)).archived_at);
        await assert.rejects(book('08'), failsWith('PATIENT_ARCHIVED'));
        await run('patients.update', patientId, { archived: false }, 2);
        assert.equal((await record('patients', patientId)).archived_at, null);
      });

      await context.test(
        'appointment status follows allowed transitions and revisions',
        async () => {
          const { id } = await book('08');
          await assert.rejects(
            run('appointments.status', id, { status: 'completed' }, 1),
            failsWith('INVALID_STATUS_TRANSITION'),
          );
          assert.equal(
            (await run('appointments.status', id, { status: 'confirmed' }, 1)).state,
            'confirmed',
          );
          await assert.rejects(
            run('appointments.status', id, { status: 'checked_in' }, 1),
            (error) => error instanceof WorkflowError && error.status === 412,
          );
          await run('appointments.status', id, { status: 'checked_in' }, 2);
          await run('appointments.status', id, { status: 'in_progress' }, 3);
          await run('appointments.status', id, { status: 'completed' }, 4);
          await assert.rejects(
            run('appointments.update', id, { reason: 'Late change' }, 5),
            failsWith('APPOINTMENT_TERMINAL'),
          );
        },
      );

      await context.test('cancelling closes open requests, patient access and work', async () => {
        const { id, requirement } = await book('09');
        const request = await collectionRequest(id, requirement);
        const token = (request.localReviewPath as string).split('=')[1];
        await service.exchangePatientSession({ token }, randomUUID());
        assert.ok((await openWork('appointment_id', id)).length > 0);
        await run('appointments.cancellation', id, { reasonCode: 'patient_request' }, 1);
        const cancelled = await record('appointments', id);
        assert.equal(cancelled.status, 'cancelled');
        assert.equal(cancelled.cancelled_by_actor_id, userId);
        assert.equal(cancelled.cancellation_reason_code, 'patient_request');
        assert.equal((await record('document_requests', request.id)).state, 'cancelled');
        assert.deepEqual(await openWork('appointment_id', id), []);
        const access = await admin.query(
          'SELECT revoked_at FROM patient_sessions WHERE request_id=$1 UNION ALL SELECT revoked_at FROM patient_access_grants WHERE request_id=$1',
          [request.id],
        );
        assert.equal(access.rowCount, 2);
        assert.ok(access.rows.every((entry) => entry.revoked_at));
      });

      await context.test('waivers complete collection work and revocation reopens it', async () => {
        const { requirement } = await book('10');
        await assert.rejects(
          run('requirements.waiver-revocation', requirement, { reasonCode: 'mistake' }, 1),
          failsWith('INVALID_REQUIREMENT_TRANSITION'),
        );
        await run('requirements.waiver', requirement, { reasonCode: 'on_file' }, 1);
        const waived = await record('visit_requirements', requirement);
        assert.equal(waived.lifecycle_state, 'waived');
        assert.equal(waived.waived_by_actor_id, userId);
        assert.deepEqual(await openWork('requirement_id', requirement), []);
        await assert.rejects(
          run('requirements.waiver', requirement, { reasonCode: 'again' }, 2),
          failsWith('INVALID_REQUIREMENT_TRANSITION'),
        );
        await run('requirements.waiver-revocation', requirement, { reasonCode: 'mistake' }, 2);
        const restored = await record('visit_requirements', requirement);
        assert.equal(restored.lifecycle_state, 'active');
        assert.equal(restored.waiver_reason_code, null);
        assert.equal((await openWork('requirement_id', requirement))[0].kind, 'collect');
      });

      await context.test('reminders cool down and reissue replaces the patient link', async () => {
        const { id, requirement } = await book('11');
        const request = await collectionRequest(id, requirement);
        const firstToken = (request.localReviewPath as string).split('=')[1];
        const requestRevision = () => revisionOf('document_requests', request.id);
        const reminder = await run('requests.reminders', request.id, {}, await requestRevision());
        assert.equal(reminder.deliveryState, 'failed');
        assert.equal(reminder.failureCode, 'DELIVERY_PROVIDER_UNAVAILABLE');
        await assert.rejects(
          run('requests.reminders', request.id, {}, await requestRevision()),
          failsWith('REMINDER_COOLDOWN'),
        );
        const reissued = await run(
          'requests.reissue',
          request.id,
          { reasonCode: 'lost_link' },
          await requestRevision(),
        );
        const nextToken = (reissued.localReviewPath as string).split('=')[1];
        assert.notEqual(nextToken, firstToken);
        await assert.rejects(service.exchangePatientSession({ token: firstToken }, randomUUID()));
        await service.exchangePatientSession({ token: nextToken }, randomUUID());

        const followUp = (await openWork('request_id', request.id)).find(
          (work) => work.kind === 'delivery_follow_up',
        );
        await assert.rejects(
          run('work-items.assignment', followUp.id, { assigneeUserId: 'someone_else' }, 1),
          failsWith('INVALID_ASSIGNEE'),
        );
        await run('work-items.assignment', followUp.id, { assigneeUserId: userId }, 1);
        assert.equal((await record('work_items', followUp.id)).assignee_user_id, userId);
        await run('work-items.completion', followUp.id, { reasonCode: 'called_patient' }, 2);
        await assert.rejects(
          run('work-items.completion', followUp.id, { reasonCode: 'again' }, 3),
          failsWith('WORK_ITEM_TERMINAL'),
        );
        const collect = (await openWork('requirement_id', requirement))[0];
        await assert.rejects(
          run(
            'work-items.completion',
            collect.id,
            { reasonCode: 'skip' },
            Number(collect.revision),
          ),
          failsWith('WORK_REQUIRES_DOMAIN_COMPLETION'),
        );

        await run(
          'requests.cancellation',
          request.id,
          { reasonCode: 'no_longer_needed' },
          await requestRevision(),
        );
        assert.equal((await record('document_requests', request.id)).state, 'cancelled');
        await assert.rejects(
          run('requests.reissue', request.id, { reasonCode: 'lost_link' }, await requestRevision()),
          failsWith('REQUEST_TERMINAL'),
        );
      });

      await context.test('templates version drafts, and archiving withdraws evidence', async () => {
        const { id, requirement } = await book('14');
        const fieldSchema = [{ key: 'patient_name', label: 'Name', type: 'text', required: true }];
        const templateId = (
          await run('templates.create', '', {
            documentTypeId,
            title: 'Synthetic consent',
            content: 'First text',
            fieldSchema,
          })
        ).id as string;
        await run('templates.update', templateId, { title: 'Synthetic consent form' }, 1);
        await run('templates.publication', templateId, {}, 2);
        const published = (await record('document_templates', templateId)).published_version_id;
        await assert.rejects(
          run('templates.version-update', published, { content: 'Changed' }, 2),
          failsWith('PUBLISHED_VERSION_IMMUTABLE'),
        );
        const draftId = (
          await run(
            'templates.versions',
            templateId,
            { content: 'Second text', fieldSchema },
            await revisionOf('document_templates', templateId),
          )
        ).templateVersionId as string;
        await run('templates.version-update', draftId, { content: 'Third text' }, 1);
        assert.equal((await record('template_versions', draftId)).content, 'Third text');

        const prepared = await run('templates.preparation', patientId, {
          patientId,
          appointmentId: id,
          requirementId: requirement,
          templateVersionId: published,
          answers: { patient_name: 'Synthetic Patient' },
        });
        const documentId = prepared.documentId as string;
        const documentRevision = () => revisionOf('documents', documentId);
        await run('documents.review', prepared.documentVersionId as string, {
          decision: 'accepted',
          requirementIds: [requirement],
          expectedDocumentRevision: await documentRevision(),
        });
        // Selecting the same accepted version again keeps exactly one active evidence link.
        await run(
          'requirements.evidence',
          requirement,
          { documentVersionId: prepared.documentVersionId },
          await revisionOf('visit_requirements', requirement),
        );
        const activeEvidence = async () =>
          (
            await admin.query(
              'SELECT id FROM requirement_evidence WHERE requirement_id=$1 AND revoked_at IS NULL',
              [requirement],
            )
          ).rowCount;
        assert.equal(await activeEvidence(), 1);
        await run(
          'documents.archive',
          documentId,
          { reasonCode: 'wrong_patient' },
          await documentRevision(),
        );
        assert.equal(await activeEvidence(), 0);
        assert.equal((await openWork('requirement_id', requirement)).length, 1);
        await assert.rejects(
          run('documents.archive', documentId, { reasonCode: 'again' }, await documentRevision()),
          failsWith('INVALID_DOCUMENT_TRANSITION'),
        );
        await run('documents.restore', documentId, {}, await documentRevision());
        assert.equal((await record('documents', documentId)).archived_at, null);
      });

      await context.test(
        'rule reconciliation is explicit and retires removed requirements',
        async () => {
          const { id, requirement } = await book('15');
          await run('rules.publication', '', { title: 'No documents', rules: [] });
          await assert.rejects(
            run('requirements.reconciliation', id, { apply: false }, 1),
            failsWith('EXPLICIT_APPLY_REQUIRED'),
          );
          const result = await run('requirements.reconciliation', id, { apply: true }, 1);
          assert.equal(result.requirementCount, 0);
          assert.equal(
            (await record('visit_requirements', requirement)).lifecycle_state,
            'retired',
          );
          assert.deepEqual(await openWork('requirement_id', requirement), []);
        },
      );

      await context.test('an unassigned provider cannot be booked', async () => {
        const providerRevision = await revisionOf('providers', providerId);
        await assert.rejects(
          run('providers.assignment', providerId, { active: 'no' }, providerRevision),
          failsWith('INVALID_ASSIGNMENT'),
        );
        await run('providers.assignment', providerId, { active: false }, providerRevision);
        await assert.rejects(book('16'), failsWith('PROVIDER_UNAVAILABLE'));
      });

      await context.test('edit forms read only their own fields for a known record', async () => {
        const patient = await service.editState(tenant, 'patients', patientId, randomUUID());
        assert.equal(patient.firstName, 'Synthetic');
        assert.equal('practiceId' in patient, false);
        await assert.rejects(
          service.editState(tenant, 'providers', providerId, randomUUID()),
          failsWith('RESOURCE_NOT_FOUND'),
        );
        await assert.rejects(
          service.editState(tenant, 'patients', randomUUID(), randomUUID()),
          failsWith('RESOURCE_NOT_FOUND'),
        );
      });
    } finally {
      await runtimePool?.end();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
      await admin.query(`DROP OWNED BY ${role}`).catch(() => undefined);
      await admin.query(`DROP ROLE IF EXISTS ${role}`);
      await admin.end();
      await rm(storage, { recursive: true, force: true });
    }
  },
);
