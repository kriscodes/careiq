'use client';

import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import type {
  Requirement,
  WorkflowActivity,
  WorkflowAdapter,
  WorkflowAppointment,
  WorkflowPatient,
  WorkflowRequest,
  WorkflowSnapshot,
} from '@/lib/api/workflow';
import { StaffPaperwork } from '../StaffPaperwork';
import { workflowActivity } from '../workflow-i18n';
import { RequestCards } from './RequestCards';
import { RequirementRow } from './RequirementRow';
import { Badge, Empty, ReadinessStrip } from './WorkspaceParts';
import { useRecordLabels } from './use-record-labels';
import type { OpenModal, PermissionCheck } from './workspace-model';

export function PatientProfile({
  patient,
  snapshot,
  adapter,
  tab,
  filter,
  activity,
  busy,
  can,
  documentList,
  onTab,
  onFilter,
  onOpenModal,
  onOpenRequirement,
  onRequestAction,
  onChanged,
}: {
  patient: WorkflowPatient;
  snapshot: WorkflowSnapshot;
  adapter: WorkflowAdapter;
  tab: string;
  filter: string;
  activity: WorkflowActivity[];
  busy: boolean;
  can: PermissionCheck;
  documentList: ReactNode;
  onTab: (tab: string) => void;
  onFilter: (filter: string) => void;
  onOpenModal: (modal: OpenModal) => void;
  onOpenRequirement: (appointment: WorkflowAppointment, requirement: Requirement) => void;
  onRequestAction: (path: string, body: unknown, request: WorkflowRequest, message: string) => void;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const { patientName } = useRecordLabels();
  return (
    <>
      <div className="wf-profile-head">
        <span className="wf-avatar">
          {patient.firstName[0]}
          {patient.lastName[0]}
        </span>
        <div>
          <h2>{patientName(patient)}</h2>
          <p>
            {patient.email ?? t('workflow.text.noEmail')} ·{' '}
            {patient.phone ?? t('workflow.text.noPhone')}
          </p>
        </div>
        <div className="wf-actions">
          {can('patient.update', patient) && (
            <button className="wf-button" onClick={() => onOpenModal({ kind: 'patient', patient })}>
              {t('workflow.text.editContact')}
            </button>
          )}
          {can('document.upload') && (
            <button
              className="wf-button"
              onClick={() => onOpenModal({ kind: 'upload', patientId: patient.id })}
            >
              {t('workflow.text.uploadDocument')}
            </button>
          )}
          {can('request.send') && (
            <button
              className="wf-button wf-primary"
              onClick={() => onOpenModal({ kind: 'request', patientId: patient.id })}
            >
              {t('workflow.text.requestDocuments')}
            </button>
          )}
        </div>
      </div>
      <div className="wf-filters" aria-label={t('workflow.text.patientSections')}>
        {['Readiness', 'Documents', 'Requests', ...(can('activity.read') ? ['Activity'] : [])].map(
          (name) => (
            <button key={name} aria-pressed={tab === name} onClick={() => onTab(name)}>
              {t(`workflow.navigation.${name.toLowerCase()}`)}
            </button>
          ),
        )}
      </div>
      {tab === 'Readiness' && (
        <PatientReadiness
          visits={snapshot.appointments.filter(
            (a) => a.patientId === patient.id && !['cancelled', 'completed'].includes(a.status),
          )}
          zone={snapshot.timeZone}
          busy={busy}
          can={can}
          onOpenRequirement={onOpenRequirement}
        />
      )}
      {tab === 'Documents' && (
        <>
          <div className="wf-filters">
            <button aria-pressed={filter === 'all'} onClick={() => onFilter('all')}>
              {t('workflow.text.activeDocuments')}
            </button>
            <button aria-pressed={filter === 'archived'} onClick={() => onFilter('archived')}>
              {t('workflow.text.archived')}
            </button>
          </div>
          {documentList}
        </>
      )}
      {tab === 'Requests' && can('documentsRead') && (
        <StaffPaperwork
          adapter={adapter}
          patientId={patient.id}
          canReview={can('document.review') && can('patientsRead')}
          canUpdate={can('patient.update')}
          canPortalManage={
            snapshot.capabilities?.paperworkManage === true &&
            can('configuration.manage') &&
            can('documentsRead')
          }
          onChanged={onChanged}
        />
      )}
      {tab === 'Requests' && (
        <RequestCards
          requests={snapshot.requests.filter((r) => r.patientId === patient.id)}
          zone={snapshot.timeZone}
          canSend={can('request.send')}
          busy={busy}
          onAction={onRequestAction}
          onCancel={(request) => onOpenModal({ kind: 'request-cancel', request })}
        />
      )}
      {tab === 'Activity' && (
        <PatientActivity events={activity} zone={snapshot.timeZone} preview={adapter.preview} />
      )}
    </>
  );
}

function PatientReadiness({
  visits,
  zone,
  busy,
  can,
  onOpenRequirement,
}: {
  visits: WorkflowAppointment[];
  zone: string;
  busy: boolean;
  can: PermissionCheck;
  onOpenRequirement: (appointment: WorkflowAppointment, requirement: Requirement) => void;
}) {
  const { t } = useI18n();
  const { pretty, dateTime } = useRecordLabels();
  return visits.length ? (
    visits.map((visit) => (
      <section className="wf-readiness-section" key={visit.id}>
        <div className="wf-section-head">
          <h2>
            {dateTime(visit.scheduledAt, zone, true)} ·{' '}
            {visit.reason ?? t('workflow.text.appointment')}
          </h2>
          <Badge>{pretty(visit.status)}</Badge>
        </div>
        <ReadinessStrip appointment={visit} />
        {visit.requirements?.map((req) => (
          <RequirementRow
            key={req.id}
            requirement={req}
            label={req.labelSnapshot ?? req.label}
            status={
              <>
                {pretty(req.progressState ?? req.state)}
                {req.reason ? ` · ${pretty(req.reason)}` : ''}
              </>
            }
            busy={busy}
            can={can}
            onOpenActions={() => onOpenRequirement(visit, req)}
          />
        ))}
      </section>
    ))
  ) : (
    <Empty title={t('workflow.text.readyForTheNextChapter')}>
      {t('workflow.text.thisPatientHasNoUpcomingAppointments')}
    </Empty>
  );
}

function PatientActivity({
  events,
  zone,
  preview,
}: {
  events: WorkflowActivity[];
  zone: string;
  preview?: boolean;
}) {
  const { t, locale } = useI18n();
  const { pretty, dateTime } = useRecordLabels();
  return (
    <ol className="wf-activity">
      {events.length ? (
        events.map((event) => (
          <li key={event.id}>
            <strong>
              {preview && event.summary === 'Synthetic insurance card added for staff review'
                ? t('workflow.demo.activityAdded')
                : preview && event.summary === 'Synthetic preview change'
                  ? t('workflow.demo.activityChanged')
                  : (event.summary ?? workflowActivity(locale, event.action))}
            </strong>
            <small>
              {preview && event.actorLabel === 'Demo staff'
                ? t('workflow.demo.staff')
                : (event.actorLabel ?? t('workflow.text.careTeam'))}{' '}
              · {dateTime(event.createdAt ?? event.occurredAt, zone, true)}
              {event.outcome ? ` · ${pretty(event.outcome)}` : ''}
            </small>
          </li>
        ))
      ) : (
        <Empty title={t('workflow.text.noActivityToShow')}>
          {t('workflow.text.authorizedWorkflowEventsWillAppearHere')}
        </Empty>
      )}
    </ol>
  );
}
