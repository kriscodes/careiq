'use client';

import Link from 'next/link';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { AccessLoading } from '@/components/access/AccessLoading';
import { localizeNotice } from '@/i18n/notice';
import { useI18n } from '@/i18n/provider';
import type { CommunicationsAdapter } from '@/lib/api/communications';
import type { WorkspaceView } from '@/lib/api/practice';
import {
  type Requirement,
  type WorkflowAdapter,
  type WorkflowAppointment,
  type WorkflowDocument,
  type WorkflowRecord,
  type WorkflowTemplate,
  allowed,
  concurrencyOf,
  loadWorkflowAvailability,
} from '@/lib/api/workflow';
import {
  type ApplicationFrameOptions,
  type ApplicationPageFrame,
  type NavigationGuard,
  isWorkspaceDestination,
  staffNavigation,
} from '@/lib/application-navigation';
import { ApplicationFrame } from './ApplicationFrame';
import { AppointmentPlanner } from './AppointmentPlanner';
import { CommunicationsWorkspace } from './CommunicationsWorkspace';
import { FormsStudio } from './FormsStudio';
import { InsuranceWorkspace } from './InsuranceWorkspace';
import { NotificationBell, NotificationInbox } from './NotificationInbox';
import { type TodayFilter, TodayOperations } from './TodayOperations';
import { WorkflowInputError } from './workflow-i18n';
import { DocumentDialog } from './workspace/DocumentDialog';
import { DocumentList } from './workspace/DocumentList';
import { DocumentsView } from './workspace/DocumentsView';
import { PatientProfile } from './workspace/PatientProfile';
import { PatientsView } from './workspace/PatientsView';
import { RequirementActionsDialog } from './workspace/RequirementActionsDialog';
import { TemplateDialog } from './workspace/TemplateDialog';
import { TemplatesView } from './workspace/TemplatesView';
import { VisitDetails } from './workspace/VisitDetails';
import { WorkItemList } from './workspace/WorkItemList';
import { WorkspaceHeader } from './workspace/WorkspaceHeader';
import { Empty, WorkflowMoreButton } from './workspace/WorkspaceParts';
import { useRecordLabels } from './workspace/use-record-labels';
import { useWorkspaceRecords } from './workspace/use-workspace-records';
import { WorkflowForm } from './workspace/forms/WorkflowForm';
import { formTextKeys } from './workspace/forms/form-text';
import { submitForm } from './workspace/forms/submit-form';
import {
  type FormValues,
  type OpenModal,
  type PermissionCheck,
  type RequirementContext,
  docVersion,
  requirementDocument,
  localInput,
  permitsView,
} from './workspace/workspace-model';

export type { WorkspaceView } from '@/lib/api/practice';

import './workflow.css';

// A component boundary keeps event callbacks opaque while the parent composes the shared frame.
function FramedWorkspace({
  renderFrame,
  options,
  children,
}: {
  renderFrame: ApplicationPageFrame;
  options: ApplicationFrameOptions;
  children: ReactNode;
}) {
  return renderFrame(children, options);
}

export function WorkflowWorkspace({
  adapter,
  practiceName,
  contextPicker,
  account,
  onAccessDenied,
  currentUserId,
  communicationsAdapter,
  initialView,
  onHome,
  accessTools,
  renderContextPicker,
  renderFrame,
  onWorkspaceViewChange,
}: {
  communicationsAdapter?: CommunicationsAdapter;
  currentUserId?: string;
  adapter: WorkflowAdapter;
  practiceName?: string;
  contextPicker?: ReactNode;
  account?: ReactNode;
  onAccessDenied?: () => void;
  initialView?: WorkspaceView;
  onHome?: () => void;
  accessTools?: (navigate: NavigationGuard) => ReactNode;
  renderContextPicker?: (navigate: NavigationGuard) => ReactNode;
  renderFrame?: ApplicationPageFrame;
  onWorkspaceViewChange?: (view: WorkspaceView) => void;
}) {
  const { t, locale, direction, uiError } = useI18n();
  const [notificationsVersion, setNotificationsVersion] = useState(0);
  const [view, setView] = useState<WorkspaceView>(initialView ?? 'Today');
  const [navigationCollapsed, setNavigationCollapsed] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioTab, setStudioTab] = useState('build');
  const [studioTemplate, setStudioTemplate] = useState<WorkflowTemplate | null>(null);
  const [studioDirty, setStudioDirty] = useState(false);
  const [serverSearch, setServerSearch] = useState('');
  const [todayFilter, setTodayFilter] = useState<TodayFilter>('all');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [patientId, setPatientId] = useState<string | null>(null);
  const [appointmentId, setAppointmentId] = useState<string | null>(null);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [processingNotice, setProcessingNotice] = useState('');
  const [secureFileUrl, setSecureFileUrl] = useState('');
  const [localPatientLink, setLocalPatientLink] = useState('');
  const [tab, setTab] = useState('Readiness');
  const [modal, setModal] = useState<OpenModal | null>(null);
  const [busy, setBusy] = useState(false);
  const [requirementAction, setRequirementAction] = useState<RequirementContext | null>(null);
  const [requirementLoading, setRequirementLoading] = useState(false);
  const requirementSelection = useRef(0);
  const quickBusy = useRef(false);
  const objectUrls = useRef<string[]>([]);
  function showError(cause: unknown, fallbackKey: string) {
    setError(cause instanceof WorkflowInputError ? cause.message : uiError(cause, fallbackKey));
  }
  const {
    snapshot,
    scheduleSnapshot,
    schedule,
    activity,
    date,
    browsingDate,
    todayDate,
    snapshotDate,
    loading,
    loadingMore,
    setBrowsingDate,
    loadMore,
    loadHistory,
    refresh,
    ...records
  } = useWorkspaceRecords({
    adapter,
    view,
    search: serverSearch,
    patientId,
    showActivity: tab === 'Activity',
    onAccessDenied,
    onLoaded: () => setError(''),
    onError: showError,
    onAccessLost(loss) {
      setModal(null);
      setSearch('');
      setLocalPatientLink('');
      if (loss !== 'records') {
        setSecureFileUrl('');
        setRequirementAction(null);
      }
      if (loss === 'page') {
        setStudioOpen(false);
        setStudioDirty(false);
        setError(t('access.home.workspaceDenied'));
      }
    },
  });
  useEffect(() => {
    const urls = objectUrls.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [adapter]);
  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = setTimeout(() => setToast(''), 6000);
    return () => clearTimeout(timer);
  }, [toast]);
  function moreButton(collection: string) {
    return snapshot?.pagination?.[collection]?.hasMore ? (
      <WorkflowMoreButton
        disabled={!!loadingMore}
        collection={collection}
        onLoad={loadMore}
        label={
          loadingMore === collection ? (
            <AccessLoading label={t('workflow.text.loading')} inline />
          ) : (
            t(`workflow.pagination.${collection}`)
          )
        }
      />
    ) : null;
  }
  useEffect(() => {
    if (view !== 'Patients') {
      return;
    }
    const timer = setTimeout(() => setServerSearch(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [view, search]);
  const navigationBlocked =
    busy ||
    !!modal ||
    !!requirementAction ||
    !!snapshot?.documents.some((item) => item.id === documentId) ||
    !!snapshot?.templates.some((item) => item.id === templateId);
  const navigateAway: NavigationGuard = (action) => {
    if (navigationBlocked || (studioDirty && !window.confirm(t('workflow.studio.discard')))) {
      return;
    }
    action();
  };
  function changeView(next: WorkspaceView) {
    if (snapshot && !permitsView(next, snapshot.capabilities)) {
      records.refuse();
      return;
    }
    records.prepareView(next);
    setAppointmentId(null);
    setStudioOpen(false);
    setStudioDirty(false);
    setView(next);
    setServerSearch('');
    setSearch('');
    setFilter('all');
    setDocumentId(null);
    setSecureFileUrl('');
    setTemplateId(null);
    onWorkspaceViewChange?.(next);
  }
  function navigate(next: WorkspaceView) {
    if (studioDirty && !window.confirm(t('workflow.studio.discard'))) {
      return;
    }
    changeView(next);
  }
  function navigateFrame(id: string) {
    if (isWorkspaceDestination(id)) {
      changeView(id);
    }
  }
  function openStudio(template: WorkflowTemplate | null, initialTab = 'build') {
    setStudioTab(initialTab);
    setTemplateId(null);
    setStudioTemplate(template);
    setStudioOpen(true);
    setNavigationCollapsed(true);
  }
  const can: PermissionCheck = (action, record) => allowed(record, action, snapshot?.capabilities);
  const patient = snapshot?.patients.find((p) => p.id === patientId);
  const appointment = snapshot?.appointments.find((a) => a.id === appointmentId);
  const selectedDocument = snapshot?.documents.find((d) => d.id === documentId);
  const selectedTemplate = snapshot?.templates.find((t) => t.id === templateId);
  const zone = snapshot?.timeZone ?? 'UTC';
  const { patientName } = useRecordLabels();
  const docs = (snapshot?.documents ?? []).filter(
    (d) =>
      (view !== 'Patients' || d.patientId === patientId) &&
      (filter === 'archived' ? !!d.archivedAt : !d.archivedAt) &&
      (filter !== 'review' || !docVersion(d)?.review) &&
      `${d.title} ${patientName(snapshot?.patients.find((p) => p.id === d.patientId))}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  async function perform(
    resource: string,
    body: unknown,
    record?: WorkflowRecord,
    method?: 'PATCH',
    key?: string,
  ) {
    const result = await adapter.command(resource, body, {
      method,
      revision: record ? concurrencyOf(record) : undefined,
      key,
      signal: records.signal(),
    });
    if (records.isActive()) {
      refresh();
    }
    return result;
  }
  async function quickAction(
    resource: string,
    body: unknown,
    record?: WorkflowRecord,
    success = t('workflow.text.updated'),
  ) {
    if (quickBusy.current) {
      return;
    }
    quickBusy.current = true;
    setBusy(true);
    try {
      const result = (await perform(resource, body, record)) as { localReviewPath?: string };
      if (records.isActive()) {
        showLocalPatientLink(result?.localReviewPath);
        setToast(success);
      }
    } catch (cause) {
      if (records.isActive()) {
        showError(cause, 'workflow.text.theUpdateCouldNotBeSaved');
      }
    } finally {
      quickBusy.current = false;
      if (records.isActive()) {
        setBusy(false);
      }
    }
  }
  function openPatient(id: string) {
    setPatientId(id);
    setTab('Readiness');
    navigate('Patients');
  }
  async function viewDocument(doc: WorkflowDocument, purpose = 'view') {
    const version = docVersion(doc);
    if (!version) {
      return;
    }
    setBusy(true);
    try {
      const blob = await adapter.file(version.id, purpose, records.signal());
      if (!records.isActive()) {
        return;
      }
      const url = URL.createObjectURL(blob);
      objectUrls.current.push(url);
      setSecureFileUrl(url);
      setToast(t('workflow.text.secureFileReadyOpenItWithTheLinkInThisDocumentPanel'));
    } catch (cause) {
      if (records.isActive()) {
        showError(cause, 'workflow.text.unableToOpenThisDocument');
      }
    } finally {
      if (records.isActive()) {
        setBusy(false);
      }
    }
  }
  function closeRequirementActions() {
    requirementSelection.current += 1;
    setRequirementAction(null);
    setRequirementLoading(false);
  }
  async function openRequirementActions(visit: WorkflowAppointment, req: Requirement) {
    const context = { appointment: visit, requirement: req };
    const selection = ++requirementSelection.current;
    setError('');
    setSecureFileUrl('');
    setRequirementAction(context);
    const target = requirementDocument(context, snapshot?.documents ?? [], adapter.preview);
    if (!can('documentsRead') || !target.documentId) {
      return;
    }
    setRequirementLoading(true);
    try {
      const document = await adapter.detail<WorkflowDocument>(
        `documents/${target.documentId}`,
        records.signal(),
      );
      if (!records.isActive() || selection !== requirementSelection.current) {
        return;
      }
      if (
        document.patientId !== visit.patientId ||
        document.documentTypeId !== req.documentTypeId
      ) {
        throw new WorkflowInputError(
          t(
            'workflow.text.thisDocumentNoLongerMatchesTheVisitRequirementRefreshTheVisitBeforeContinuing',
          ),
        );
      }
      records.putDocument(document);
    } catch (cause) {
      if (records.isActive() && selection === requirementSelection.current) {
        showError(cause, 'workflow.text.theDocumentCouldNotBeOpenedPleaseTryAgain');
      }
    } finally {
      if (records.isActive() && selection === requirementSelection.current) {
        setRequirementLoading(false);
      }
    }
  }
  function chooseRequirementAction(next: OpenModal) {
    closeRequirementActions();
    setModal(next);
  }
  async function submitModal(values: FormValues, file: File | null, key: string) {
    if (!modal || !snapshot) {
      return;
    }
    const result = await submitForm({
      modal,
      values,
      file,
      snapshot,
      t,
      save: (resource, body, record, method) => perform(resource, body, record, method, key),
      upload: (uploadPatientId, uploadFile, input) =>
        adapter.upload(uploadPatientId, uploadFile, input, key, records.signal()),
    });
    if (!records.isActive()) {
      return;
    }
    if (result.createdPatientId) {
      setPatientId(result.createdPatientId);
    }
    if (result.processingNotice) {
      setProcessingNotice(result.processingNotice);
    }
    showLocalPatientLink(result.localReviewPath);
    setModal(null);
    refresh();
    setToast(t(formTextKeys(modal).saved));
  }
  function showLocalPatientLink(path?: string) {
    if (path?.startsWith('/patient-workflow#')) {
      setLocalPatientLink(path);
    }
  }
  function openDocument(id: string) {
    setError('');
    setSecureFileUrl('');
    setDocumentId(id);
  }
  function openPatientTab(id: string, nextTab: string) {
    openPatient(id);
    setTab(nextTab);
    closeRequirementActions();
  }
  function changeVisitStatus(visit: WorkflowAppointment, status: string) {
    void quickAction(
      `appointments/${visit.id}/status`,
      { status },
      visit,
      t('workflow.text.visitStatusUpdated'),
    );
  }

  const documentList = (
    <>
      <DocumentList documents={docs} patients={snapshot?.patients ?? []} onOpen={openDocument} />
      {moreButton('documents')}
    </>
  );
  const visitDetails = snapshot ? (
    <aside className="wf-detail-panel">
      {appointment ? (
        <VisitDetails
          appointment={appointment}
          patients={snapshot.patients}
          zone={zone}
          inSchedule={view === 'Schedule'}
          busy={busy}
          can={can}
          onClose={() => setAppointmentId(null)}
          onOpenRequirement={(visit, req) => void openRequirementActions(visit, req)}
          onOpenPatient={openPatient}
          onOpenModal={setModal}
          onStatusChange={changeVisitStatus}
        />
      ) : (
        <WorkItemList
          snapshot={snapshot}
          preview={adapter.preview}
          currentUserId={currentUserId}
          busy={busy}
          can={can}
          onOpen={(work) => {
            if (work.documentId) {
              navigate('Documents');
              setDocumentId(work.documentId);
            } else if (work.patientId) {
              openPatient(work.patientId);
            }
          }}
          onAssign={(work, assigneeUserId) =>
            void quickAction(
              `work-items/${work.id}/assignment`,
              { assigneeUserId },
              work,
              t('workflow.text.workAssignmentUpdated'),
            )
          }
          more={moreButton('workItems')}
        />
      )}
    </aside>
  ) : null;
  const navigationItems = staffNavigation(t, locale, false, true);
  const content = (
    <>
      {!studioOpen && (
        <WorkspaceHeader
          view={view}
          patient={patient}
          can={can}
          onNewPatient={() => setModal({ kind: 'patient' })}
          onBook={() => setModal({ kind: 'booking', patientId: patient?.id })}
        />
      )}
      {loading && snapshot && (
        <AccessLoading label={t('workflow.text.updatingYourFrontDesk')} inline announce />
      )}
      {processingNotice && (
        <div className="wf-notice" role="status">
          {localizeNotice(t, processingNotice)}
          <button className="wf-link" onClick={() => setProcessingNotice('')}>
            {t('workflow.text.dismiss')}
          </button>
        </div>
      )}
      {error && (
        <div className="wf-notice wf-error" role="alert">
          <p>{localizeNotice(t, error)}</p>
          <button
            className="wf-link"
            onClick={() => {
              setError('');
              records.retry();
            }}
          >
            {t('workflow.text.refreshRecords')}
          </button>
        </div>
      )}
      {(loading && !snapshot) || (snapshot && snapshotDate !== date) ? (
        <AccessLoading label={t('workflow.text.openingYourFrontDesk')} panel />
      ) : !snapshot ? (
        <Empty title={t('workflow.text.weCouldnTOpenThisLocation')}>
          {t('workflow.text.useRefreshRecordsToTryAgain')}
        </Empty>
      ) : (
        <>
          {!Object.entries(snapshot.capabilities ?? {}).some(
            ([key, value]) =>
              /Create|Update|Upload|Review|Manage|Send|Archive|Waive/.test(key) && value === true,
          ) && (
            <div className="wf-notice">
              {t(
                'workflow.text.youHaveReadOnlyAccessToThisLocationAskAPracticeAdministratorToUpdateYourPermissionsIfNeeded',
              )}
            </div>
          )}
          {view === 'Communications' &&
            communicationsAdapter &&
            snapshot.capabilities?.patientsRead === true &&
            snapshot.capabilities?.documentsRead === true && (
              <CommunicationsWorkspace
                adapter={communicationsAdapter}
                snapshot={snapshot}
                onChanged={refresh}
              />
            )}
          {view === 'Notifications' &&
            communicationsAdapter &&
            snapshot.capabilities?.appointmentsRead === true && (
              <NotificationInbox
                adapter={communicationsAdapter}
                snapshot={snapshot}
                onUnreadChanged={() => setNotificationsVersion((value) => value + 1)}
                onOpenWork={(notification) => {
                  const work = notification.workItem;
                  if (!work) {
                    return;
                  }
                  refresh();
                  if (work.patientId) {
                    openPatient(work.patientId);
                  } else if (work.appointmentId) {
                    navigate('Schedule');
                    setAppointmentId(work.appointmentId);
                  } else {
                    navigate('Today');
                  }
                }}
              />
            )}
          {(view === 'Manager' || view === 'Insurance') && adapter.insurance && (
            <InsuranceWorkspace
              adapter={adapter.insurance}
              snapshot={snapshot}
              mode={view === 'Manager' ? 'manager' : 'insurance'}
              date={date}
              onDateChange={setBrowsingDate}
              onOpenQueue={() => navigate('Insurance')}
              onOpenSchedule={() => navigate('Schedule')}
              onLoadAppointments={() => void loadMore('appointments')}
            />
          )}
          {view === 'Today' && (
            <TodayOperations
              snapshot={snapshot}
              date={todayDate}
              selectedId={appointmentId}
              filter={todayFilter}
              onFilterChange={setTodayFilter}
              busy={busy}
              refreshing={loading}
              onSelect={(visit) => setAppointmentId(visit.id)}
              canUpdate={(visit) => can('appointment.update', visit)}
              onAdvance={changeVisitStatus}
              onRefresh={refresh}
              details={visitDetails}
              more={moreButton('appointments')}
            />
          )}
          {view === 'Schedule' && (
            <>
              <AppointmentPlanner
                date={browsingDate}
                timeZone={snapshot.timeZone}
                appointments={scheduleSnapshot?.appointments ?? []}
                patients={scheduleSnapshot?.patients ?? []}
                providers={scheduleSnapshot?.providers ?? snapshot.providers}
                visitTypes={scheduleSnapshot?.visitTypes ?? snapshot.visitTypes}
                selectedAppointmentId={appointmentId}
                loading={schedule.loading || (!scheduleSnapshot && !schedule.error)}
                error={schedule.error}
                busy={busy}
                canBook={can('appointment.create')}
                onDateChange={(value) => {
                  setAppointmentId(null);
                  setBrowsingDate(value);
                }}
                onSelect={(visit) => setAppointmentId(visit.id)}
                onBook={(slot) =>
                  setModal({
                    kind: 'booking',
                    initialScheduledAt: slot?.scheduledAt,
                    initialProviderId: slot?.providerId,
                    initialDurationMinutes: slot?.durationMinutes,
                  })
                }
                availabilityScope={adapter}
                onCheckAvailability={(input) =>
                  loadWorkflowAvailability(
                    adapter,
                    {
                      providerId: input.providerId,
                      date: input.date,
                      durationMinutes: input.durationMinutes,
                    },
                    input.signal,
                  )
                }
              />
              {schedule.error && (
                <button type="button" className="wf-button" onClick={refresh}>
                  {t('workflow.text.refreshRecords')}
                </button>
              )}
              {scheduleSnapshot && appointment && (
                <div className="wf-planner-visit-detail">{visitDetails}</div>
              )}
            </>
          )}
          {view === 'Patients' && (
            <PatientsView
              patients={snapshot.patients}
              search={search}
              onSearch={(value) => {
                setSearch(value);
                setPatientId(null);
              }}
              onSelect={(id) => {
                setPatientId(id);
                setTab('Readiness');
              }}
              onShowAll={() => setPatientId(null)}
              more={moreButton('patients')}
              profile={
                patient && (
                  <PatientProfile
                    patient={patient}
                    snapshot={snapshot}
                    adapter={adapter}
                    tab={tab}
                    filter={filter}
                    activity={activity}
                    busy={busy}
                    can={can}
                    documentList={documentList}
                    onTab={(name) => {
                      setTab(name);
                      setDocumentId(null);
                      setFilter('all');
                    }}
                    onFilter={setFilter}
                    onOpenModal={setModal}
                    onOpenRequirement={(visit, req) => void openRequirementActions(visit, req)}
                    onRequestAction={(path, body, record, message) =>
                      void quickAction(path, body, record, message)
                    }
                    onChanged={refresh}
                  />
                )
              }
            />
          )}
          {view === 'Documents' && (
            <DocumentsView
              search={search}
              filter={filter}
              can={can}
              onSearch={setSearch}
              onFilter={setFilter}
              onUpload={() => setModal({ kind: 'upload' })}
            >
              {documentList}
            </DocumentsView>
          )}
          {view === 'Templates' && studioOpen && (
            <FormsStudio
              key={studioTemplate?.id ?? 'new'}
              initialTab={studioTab}
              adapter={adapter}
              snapshot={snapshot}
              template={studioTemplate}
              canManage={can('configuration.manage')}
              onChanged={refresh}
              onClose={() => {
                setStudioOpen(false);
                setStudioDirty(false);
              }}
              onDirtyChange={setStudioDirty}
            />
          )}
          {view === 'Templates' && !studioOpen && (
            <TemplatesView
              snapshot={snapshot}
              adapter={adapter}
              can={can}
              onChanged={refresh}
              onNewTemplate={() => setModal({ kind: 'template' })}
              onOpenStudio={() => openStudio(null)}
              onOpenTemplate={(id) => {
                setError('');
                setTemplateId(id);
              }}
              moreButton={moreButton}
            />
          )}
        </>
      )}
      {localPatientLink && (
        <div className="wf-notice">
          {t('workflow.text.localReviewRequestReady')}
          <a className="wf-link" href={localPatientLink} target="_blank" rel="noreferrer">
            {t('workflow.text.openPatientWorkflow')}
          </a>
          <button className="wf-link" onClick={() => setLocalPatientLink('')}>
            {t('workflow.text.dismiss')}
          </button>
        </div>
      )}
      <div className="wf-toast" role="status" aria-live="polite">
        {toast && <span>✓ {localizeNotice(t, toast)}</span>}
      </div>
      {snapshot && requirementAction && (
        <RequirementActionsDialog
          context={requirementAction}
          snapshot={snapshot}
          preview={adapter.preview}
          loading={requirementLoading}
          error={error}
          secureFileUrl={secureFileUrl}
          busy={busy}
          can={can}
          onClose={closeRequirementActions}
          onOpenModal={chooseRequirementAction}
          onViewDocument={(document) => void viewDocument(document)}
          onOpenHistory={(id) => {
            setDocumentId(id);
            setSecureFileUrl('');
            closeRequirementActions();
          }}
          onOpenPatientTab={openPatientTab}
        />
      )}
      {snapshot && selectedDocument && (
        <DocumentDialog
          document={selectedDocument}
          snapshot={snapshot}
          error={error}
          secureFileUrl={secureFileUrl}
          busy={busy}
          pageBusy={loadingMore}
          can={can}
          onClose={() => setDocumentId(null)}
          onOpenModal={(next) => {
            setDocumentId(null);
            setModal(next);
          }}
          onViewDocument={(document) => void viewDocument(document)}
          onMakeCurrent={(documentVersionId) =>
            void quickAction(
              `documents/${selectedDocument.id}/current-version`,
              { documentVersionId, reasonCode: 'selected_valid_candidate' },
              selectedDocument,
              t('workflow.text.currentDocumentVersionUpdated'),
            )
          }
          onLoadHistory={() => void loadHistory('documentVersions', selectedDocument.id)}
        />
      )}
      {snapshot && selectedTemplate && (
        <TemplateDialog
          template={selectedTemplate}
          snapshot={snapshot}
          error={error}
          busy={busy}
          pageBusy={loadingMore}
          can={can}
          onClose={() => setTemplateId(null)}
          onOpenModal={(next) => {
            setTemplateId(null);
            setModal(next);
          }}
          onOpenStudio={(initialTab) => openStudio(selectedTemplate, initialTab)}
          onPublish={(version) =>
            void quickAction(
              `templates/${selectedTemplate.id}/publication`,
              {
                versionId: version.id,
                ...(version.schemaVersion === 2
                  ? {
                      expectedDraftRevision: version.revision ?? version.concurrency?.revision ?? 1,
                    }
                  : {}),
              },
              selectedTemplate,
              t('workflow.text.templatePublished'),
            )
          }
          onLoadHistory={() => void loadHistory('templateVersions', selectedTemplate.id)}
        />
      )}
      {snapshot && modal && (
        <WorkflowForm
          key={`${modal.kind}:${modal.patient?.id ?? modal.appointment?.id ?? modal.document?.id ?? modal.template?.id ?? 'new'}:${modal.versionId ?? ''}:${modal.requirement?.id ?? ''}`}
          modal={modal}
          snapshot={snapshot}
          date={
            modal.appointment ? localInput(modal.appointment.scheduledAt, zone).slice(0, 10) : date
          }
          onSubmit={submitModal}
          onBusyChange={setBusy}
          onClose={() => !busy && setModal(null)}
          adapter={adapter}
        />
      )}
    </>
  );
  const tools = (
    <>
      {communicationsAdapter && snapshot?.capabilities?.appointmentsRead === true && (
        <NotificationBell
          adapter={communicationsAdapter}
          version={notificationsVersion}
          onOpen={() => navigateAway(() => changeView('Notifications'))}
        />
      )}
      <span className="wf-muted" dir="ltr">
        {zone}
      </span>
    </>
  );
  if (renderFrame) {
    return (
      <FramedWorkspace
        renderFrame={renderFrame}
        options={{
          activeItem: view,
          navigate: navigateFrame,
          guard: navigateAway,
          tools,
          blocked: navigationBlocked,
        }}
      >
        {content}
      </FramedWorkspace>
    );
  }
  return (
    <div className="wf-root cq-application-frame" lang={locale} dir={direction}>
      {adapter.preview && (
        <div className="wf-preview-banner">
          <strong>{t('workflow.text.designPreview')}</strong>
          <span>
            {t(
              'workflow.text.allRecordsAreSyntheticChangesStayInThisBrowserNoMessagesAreDelivered',
            )}
          </span>
          <button
            onClick={() =>
              navigateAway(() => {
                localStorage.removeItem('careiq-synthetic-workflow-v1');
                window.location.reload();
              })
            }
          >
            {t('workflow.text.resetPreview')}
          </button>
        </div>
      )}
      <ApplicationFrame
        embedded
        practiceName={practiceName}
        locationName={snapshot?.location?.name ?? t('workflow.text.yourLocation')}
        contextPicker={renderContextPicker ? renderContextPicker(navigateAway) : contextPicker}
        account={account}
        items={navigationItems}
        activeItem={view}
        onNavigate={(id) =>
          navigateAway(() => {
            if (id === 'Home') {
              if (onHome) {
                onHome();
              } else {
                window.location.assign(new URL('/', window.location.href).href);
              }
            } else {
              navigateFrame(id);
            }
          })
        }
        collapsed={navigationCollapsed}
        onCollapsedChange={setNavigationCollapsed}
        footer={
          <Link
            className="wf-link"
            href="/audit"
            onClick={(event) => {
              let allowed = false;
              navigateAway(() => {
                allowed = true;
              }, event.currentTarget);
              if (!allowed) {
                event.preventDefault();
              }
            }}
          >
            {t('workflow.text.auditReview')}
          </Link>
        }
        tools={
          <>
            {accessTools?.(navigateAway)}
            {tools}
          </>
        }
      >
        {content}
      </ApplicationFrame>
    </div>
  );
}
