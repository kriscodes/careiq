'use client';

import Link from 'next/link';
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from 'react';
import { AccessLoading } from '@/components/access/AccessLoading';
import { localizeNotice } from '@/i18n/notice';
import { useI18n } from '@/i18n/provider';
import { ApiError } from '@/lib/api/client';
import type { CommunicationsAdapter } from '@/lib/api/communications';
import type { WorkspaceView } from '@/lib/api/practice';
import {
  type Requirement,
  type TemplateField,
  type WorkflowActivity,
  type WorkflowAdapter,
  type WorkflowAppointment,
  type WorkflowDocument,
  type WorkflowPatient,
  type WorkflowRecord,
  type WorkflowRequest,
  type WorkflowSnapshot,
  type WorkflowTemplate,
  allowed,
  concurrencyOf,
  loadWorkflowAvailability,
  loadWorkflowSchedule,
  normalizeSnapshot,
  patientName as recordPatientName,
} from '@/lib/api/workflow';
import {
  type ApplicationFrameOptions,
  type ApplicationPageFrame,
  type NavigationGuard,
  isWorkspaceDestination,
  staffNavigation,
} from '@/lib/application-navigation';
import { appointmentWeekDates } from '@/lib/appointment-calendar';
import { practiceDateKey } from '@/lib/today-operations';
import { instantFromLocal } from '@/lib/workflow-dates';
import { Modal } from '../Modal';
import { ApplicationFrame } from './ApplicationFrame';
import { AppointmentPlanner } from './AppointmentPlanner';
import { CommunicationsWorkspace } from './CommunicationsWorkspace';
import { FormsStudio } from './FormsStudio';
import { InsuranceWorkspace } from './InsuranceWorkspace';
import { NotificationBell, NotificationInbox } from './NotificationInbox';
import { StaffPaperwork } from './StaffPaperwork';
import { type TodayFilter, TodayOperations } from './TodayOperations';
import { WorkflowSetup } from './WorkflowSetup';
import { communicationText } from './communication-i18n';
import {
  WorkflowInputError,
  workflowActivity,
  workflowDate,
  workflowStatus,
} from './workflow-i18n';
import { RequestCards } from './workspace/RequestCards';
import { Badge, Empty, ReadinessStrip, WorkflowMoreButton } from './workspace/WorkspaceParts';
import { WorkflowForm } from './workspace/forms/WorkflowForm';
import {
  type OpenModal,
  type Values,
  docVersion,
  documentState,
  localInput,
  permitsView,
} from './workspace/workspace-model';

export type { WorkspaceView } from '@/lib/api/practice';

import './workflow.css';

type View = WorkspaceView;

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

const todayKey = () => new Date().toLocaleDateString('en-CA');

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
  const { t, locale, direction, formatNumber, uiError } = useI18n();
  const navLabel = (value: View) =>
    value === 'Communications' || value === 'Notifications'
      ? communicationText(locale, value.toLowerCase())
      : t(`workflow.navigation.${value.toLowerCase()}`);
  const [notificationsVersion, setNotificationsVersion] = useState(0);
  const pretty = (value?: string | null) => workflowStatus(locale, value);
  const dateTime = (value: string | null | undefined, zone: string, date = false) =>
    workflowDate(locale, value, zone, date);
  const patientName = (patient?: Parameters<typeof recordPatientName>[0]) =>
    patient ? recordPatientName(patient) : t('workflow.labels.patientUnavailable');
  const [view, setView] = useState<View>(initialView ?? 'Today');
  const [navigationCollapsed, setNavigationCollapsed] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioTab, setStudioTab] = useState('build');
  const [studioTemplate, setStudioTemplate] = useState<WorkflowTemplate | null>(null);
  const [studioDirty, setStudioDirty] = useState(false);
  const [serverSearch, setServerSearch] = useState('');
  const [baseSnapshot, setSnapshot] = useState<WorkflowSnapshot | null>(null);
  const [scheduleState, setScheduleState] = useState<{
    key: string;
    data: WorkflowSnapshot | null;
    error: string;
    loading: boolean;
  }>({ key: '', data: null, error: '', loading: false });
  const [browsingDate, setDate] = useState(adapter.preview ? '2026-10-16' : todayKey);
  const [todayDate, setTodayDate] = useState(adapter.preview ? '2026-10-16' : todayKey);
  const [snapshotDate, setSnapshotDate] = useState('');
  const [todayFilter, setTodayFilter] = useState<TodayFilter>('all');
  const date = view === 'Today' ? todayDate : browsingDate;
  const scheduleWeekKey = appointmentWeekDates(browsingDate).join(',');
  const scheduleSnapshot = scheduleState.key === scheduleWeekKey ? scheduleState.data : null;
  const snapshot =
    view === 'Schedule' && baseSnapshot && scheduleSnapshot ? scheduleSnapshot : baseSnapshot;
  const [pageBusy, setPageBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [reload, setReload] = useState(0);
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
  const [activity, setActivity] = useState<WorkflowActivity[]>([]);
  const [requirementAction, setRequirementAction] = useState<{
    appointment: WorkflowAppointment;
    requirement: Requirement;
  } | null>(null);
  const [requirementLoading, setRequirementLoading] = useState(false);
  const requirementSelection = useRef(0);
  const dateResolved = useRef(!!adapter.preview);
  const snapshotDenied = useRef(false);
  const quickBusy = useRef(false);
  const objectUrls = useRef<string[]>([]);
  const lifetime = useRef<AbortController | null>(null);
  const active = useRef(true);
  const showLoadError = useEffectEvent((cause: unknown, fallback: string) =>
    setError(uiError(cause, fallback)),
  );
  const receiveSnapshot = useEffectEvent((data: WorkflowSnapshot) => {
    // The snapshot is newer authority than /me and must still admit the open page.
    if (!permitsView(view, data.capabilities)) {
      snapshotDenied.current = true;
      setSnapshot(null);
      setScheduleState({ key: '', data: null, error: '', loading: false });
      setModal(null);
      setSearch('');
      setActivity([]);
      setLocalPatientLink('');
      setSecureFileUrl('');
      setRequirementAction(null);
      setStudioOpen(false);
      setStudioDirty(false);
      setError(t('access.home.workspaceDenied'));
      onAccessDenied?.();
      return false;
    }
    setSnapshot(data);
    setError('');
    return true;
  });
  useEffect(() => {
    active.current = true;
    lifetime.current = new AbortController();
    const urls = objectUrls.current;
    return () => {
      active.current = false;
      lifetime.current?.abort();
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [adapter]);
  useEffect(() => {
    if (snapshotDenied.current) {
      return;
    }
    const controller = new AbortController();
    let current = true;
    queueMicrotask(() => {
      if (current) {
        setLoading(true);
      }
    });
    adapter
      .load(date, controller.signal, { q: serverSearch })
      .then((data) => {
        if (current) {
          if (!receiveSnapshot(data)) {
            return;
          }
          setSnapshotDate(date);
          if (!dateResolved.current) {
            dateResolved.current = true;
            const locationDate = practiceDateKey(new Date(), data.timeZone);
            setTodayDate(locationDate);
            if (locationDate !== date) {
              setDate(locationDate);
            }
          }
        }
      })
      .catch((cause) => {
        if (current) {
          showLoadError(cause, 'workflow.text.unableToOpenTheWorkflow');
          if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
            setSnapshot(null);
            setScheduleState({ key: '', data: null, error: '', loading: false });
            setModal(null);
            setSearch('');
            setActivity([]);
            setLocalPatientLink('');
            onAccessDenied?.();
          }
        }
      })
      .finally(() => {
        if (current) {
          setLoading(false);
        }
      });
    return () => {
      current = false;
      controller.abort();
    };
  }, [adapter, date, reload, onAccessDenied, serverSearch]);
  useEffect(() => {
    if (adapter.preview || !baseSnapshot?.timeZone) {
      return;
    }
    const update = () => setTodayDate(practiceDateKey(new Date(), baseSnapshot.timeZone));
    const timer = window.setInterval(update, 30_000);
    const foreground = () => {
      if (document.visibilityState === 'visible') {
        update();
      }
    };
    document.addEventListener('visibilitychange', foreground);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [adapter.preview, baseSnapshot?.timeZone]);
  const scheduleErrorText = useEffectEvent((cause: unknown) =>
    uiError(cause, 'workflow.today.plannerLoadError'),
  );
  useEffect(() => {
    if (
      view !== 'Schedule' ||
      !baseSnapshot?.capabilities?.appointmentsRead ||
      snapshotDenied.current
    ) {
      return;
    }
    const controller = new AbortController();
    const key = scheduleWeekKey;
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        setScheduleState({ key, data: null, error: '', loading: true });
      }
    });
    void loadWorkflowSchedule(adapter, key.split(','), controller.signal)
      .then((data) => {
        if (controller.signal.aborted) {
          return;
        }
        if (data.capabilities?.appointmentsRead !== true) {
          throw new ApiError(403, 'FORBIDDEN', 'FORBIDDEN');
        }
        setScheduleState({ key, data, error: '', loading: false });
      })
      .catch((cause) => {
        if (controller.signal.aborted) {
          return;
        }
        if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
          snapshotDenied.current = true;
          setSnapshot(null);
          setScheduleState({ key: '', data: null, error: '', loading: false });
          setModal(null);
          setSearch('');
          setActivity([]);
          setRequirementAction(null);
          setLocalPatientLink('');
          setSecureFileUrl('');
          setScheduleState({ key, data: null, error: '', loading: false });
          onAccessDenied?.();
        } else {
          setScheduleState({ key, data: null, error: scheduleErrorText(cause), loading: false });
        }
      });
    return () => controller.abort();
  }, [
    adapter,
    scheduleWeekKey,
    reload,
    view,
    baseSnapshot?.capabilities?.appointmentsRead,
    onAccessDenied,
  ]);
  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = setTimeout(() => setToast(''), 6000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (tab !== 'Activity' || !patientId || !snapshot?.capabilities?.activityRead) {
      return;
    }
    const controller = new AbortController();
    adapter
      .detail<WorkflowActivity[] | { items: WorkflowActivity[] }>(
        `activity?patientId=${encodeURIComponent(patientId)}`,
        controller.signal,
      )
      .then((data) => setActivity(Array.isArray(data) ? data : (data.items ?? [])))
      .catch((cause) => {
        if (!controller.signal.aborted) {
          showLoadError(cause, 'workflow.text.unableToLoadActivity');
        }
      });
    return () => {
      controller.abort();
      setActivity([]);
    };
  }, [adapter, patientId, tab, snapshot?.capabilities?.activityRead]);
  useEffect(() => {
    if (view !== 'Patients' || !patientId || !snapshot?.asOf) {
      return;
    }
    const controller = new AbortController();
    adapter
      .detail<
        WorkflowPatient & {
          appointments?: WorkflowAppointment[];
          documents?: WorkflowDocument[];
          requests?: WorkflowRequest[];
        }
      >(`patients/${patientId}`, controller.signal)
      .then((detail) => {
        if (controller.signal.aborted) {
          return;
        }
        setSnapshot((current) => {
          if (!current) {
            return current;
          }
          const merge = <T extends { id: string }>(old: T[], incoming: T[] = []) => [
            ...old.filter((item) => !incoming.some((next) => next.id === item.id)),
            ...incoming,
          ];
          return normalizeSnapshot({
            ...current,
            patients: merge(current.patients, [detail]),
            appointments: merge(current.appointments, detail.appointments),
            documents: merge(current.documents, detail.documents),
            requests: merge(
              current.requests,
              detail.requests?.map((request) => ({
                ...request,
                status: request.status ?? request.state ?? 'open',
              })),
            ),
          });
        });
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          showLoadError(cause, 'workflow.text.thePatientProfileCouldNotBeOpened');
        }
      });
    return () => controller.abort();
  }, [adapter, patientId, view, snapshot?.asOf]);
  function updateActiveSnapshot(
    update: (current: WorkflowSnapshot | null) => WorkflowSnapshot | null,
  ) {
    if (view === 'Schedule') {
      setScheduleState((current) =>
        current.key === scheduleWeekKey ? { ...current, data: update(current.data) } : current,
      );
    } else {
      setSnapshot(update);
    }
  }
  async function loadMore(collection: string) {
    if (!snapshot?.pagination?.[collection]?.nextCursor || pageBusy) {
      return;
    }
    setPageBusy(collection);
    try {
      const resource =
        (
          {
            visitTypes: 'visit-types',
            documentTypes: 'document-types',
            workItems: 'work-items',
          } as Record<string, string>
        )[collection] ?? collection;
      const page = await adapter.page<WorkflowRecord>(
        `${resource}?cursor=${encodeURIComponent(snapshot.pagination[collection].nextCursor!)}&date=${date}&q=${encodeURIComponent(serverSearch)}`,
        lifetime.current?.signal,
      );
      if (!active.current) {
        return;
      }
      updateActiveSnapshot((current) => {
        if (!current) {
          return current;
        }
        const old =
          ((current as unknown as Record<string, unknown>)[collection] as WorkflowRecord[]) ?? [];
        const merged = [
          ...old,
          ...page.data.filter((item) => !old.some((previous) => previous.id === item.id)),
        ];
        return normalizeSnapshot({
          ...current,
          [collection]: merged,
          pagination: { ...current.pagination, [collection]: page.pagination },
        } as WorkflowSnapshot);
      });
    } catch (cause) {
      if (active.current) {
        setError(
          cause instanceof WorkflowInputError
            ? cause.message
            : uiError(cause, 'workflow.text.unableToLoadMoreRecords'),
        );
      }
    } finally {
      if (active.current) {
        setPageBusy('');
      }
    }
  }
  async function loadHistory(kind: 'documentVersions' | 'templateVersions', id: string) {
    const cursor = snapshot?.relatedPagination?.[kind]?.[id]?.nextCursor;
    if (!cursor || pageBusy) {
      return;
    }
    setPageBusy(id);
    try {
      const page = await adapter.page<WorkflowRecord>(
        `${kind === 'documentVersions' ? 'documents' : 'templates'}/${id}/versions?cursor=${encodeURIComponent(cursor)}&limit=20`,
        lifetime.current?.signal,
      );
      if (!active.current) {
        return;
      }
      updateActiveSnapshot((current) => {
        if (!current) {
          return current;
        }
        const collection = kind === 'documentVersions' ? 'documents' : 'templates';
        const records = current[collection].map((record) =>
          record.id === id
            ? {
                ...record,
                versions: [
                  ...(record.versions ?? []),
                  ...page.data.filter(
                    (next) => !record.versions?.some((old) => old.id === next.id),
                  ),
                ],
              }
            : record,
        );
        return normalizeSnapshot({
          ...current,
          [collection]: records,
          relatedPagination: {
            ...current.relatedPagination,
            [kind]: { ...current.relatedPagination?.[kind], [id]: page.pagination },
          },
        } as WorkflowSnapshot);
      });
    } catch (cause) {
      if (active.current) {
        setError(
          cause instanceof WorkflowInputError
            ? cause.message
            : uiError(cause, 'workflow.text.unableToLoadVersionHistory'),
        );
      }
    } finally {
      if (active.current) {
        setPageBusy('');
      }
    }
  }
  function moreButton(collection: string) {
    return snapshot?.pagination?.[collection]?.hasMore ? (
      <WorkflowMoreButton
        disabled={!!pageBusy}
        collection={collection}
        onLoad={loadMore}
        label={
          pageBusy === collection ? (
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
  function changeView(next: View) {
    if (snapshot && !permitsView(next, snapshot.capabilities)) {
      snapshotDenied.current = true;
      setSnapshot(null);
      setScheduleState({ key: '', data: null, error: '', loading: false });
      setModal(null);
      setSearch('');
      setActivity([]);
      setLocalPatientLink('');
      setSecureFileUrl('');
      setRequirementAction(null);
      setStudioOpen(false);
      setStudioDirty(false);
      setError(t('access.home.workspaceDenied'));
      onAccessDenied?.();
      return;
    }
    if (next === 'Today' && !adapter.preview && snapshot?.timeZone) {
      setTodayDate(practiceDateKey(new Date(), snapshot.timeZone));
    }
    setAppointmentId(null);
    setScheduleState((current) =>
      next === 'Schedule' ? current : { key: '', data: null, error: '', loading: false },
    );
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
  function navigate(next: View) {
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
  const can = (action: string, record?: WorkflowRecord) =>
    allowed(record, action, snapshot?.capabilities);
  const patient = snapshot?.patients.find((p) => p.id === patientId);
  const appointment = snapshot?.appointments.find((a) => a.id === appointmentId);
  const selectedDocument = snapshot?.documents.find((d) => d.id === documentId);
  const selectedTemplate = snapshot?.templates.find((t) => t.id === templateId);
  const zone = snapshot?.timeZone ?? 'UTC';
  const matchingPatients =
    snapshot?.patients.filter((p) =>
      `${patientName(p)} ${p.email ?? ''} ${p.phone ?? ''}`
        .toLowerCase()
        .includes(search.toLowerCase()),
    ) ?? [];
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
      signal: lifetime.current?.signal,
    });
    if (active.current) {
      setReload((r) => r + 1);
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
      if (active.current) {
        if (result?.localReviewPath?.startsWith('/patient-workflow#')) {
          setLocalPatientLink(result.localReviewPath);
        }
        setToast(success);
      }
    } catch (cause) {
      if (active.current) {
        setError(
          cause instanceof WorkflowInputError
            ? cause.message
            : uiError(cause, 'workflow.text.theUpdateCouldNotBeSaved'),
        );
      }
    } finally {
      quickBusy.current = false;
      if (active.current) {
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
      const blob = await adapter.file(version.id, purpose, lifetime.current?.signal);
      if (!active.current) {
        return;
      }
      const url = URL.createObjectURL(blob);
      objectUrls.current.push(url);
      setSecureFileUrl(url);
      setToast(t('workflow.text.secureFileReadyOpenItWithTheLinkInThisDocumentPanel'));
    } catch (cause) {
      if (active.current) {
        setError(
          cause instanceof WorkflowInputError
            ? cause.message
            : uiError(cause, 'workflow.text.unableToOpenThisDocument'),
        );
      }
    } finally {
      if (active.current) {
        setBusy(false);
      }
    }
  }
  function closeRequirementActions() {
    requirementSelection.current += 1;
    setRequirementAction(null);
    setRequirementLoading(false);
  }
  function requirementDocument(context: {
    appointment: WorkflowAppointment;
    requirement: Requirement;
  }) {
    const req = context.requirement;
    const evidence = req.progressState === 'satisfied' ? req.selectedEvidence : null;
    const versionId =
      evidence?.documentVersionId ??
      req.candidateVersionId ??
      req.evidenceVersionId ??
      req.documentVersionId;
    const id = evidence?.documentId ?? (evidence ? undefined : req.candidateDocumentId);
    const documents = (snapshot?.documents ?? []).filter(
      (doc) =>
        doc.patientId === context.appointment.patientId &&
        doc.documentTypeId === req.documentTypeId,
    );
    const document = id
      ? documents.find((doc) => doc.id === id)
      : versionId
        ? documents.find((doc) => docVersion(doc, versionId))
        : adapter.preview && documents.length === 1
          ? documents[0]
          : undefined;
    return {
      document,
      documentId: id ?? document?.id,
      versionId: versionId ?? (adapter.preview && document ? docVersion(document)?.id : undefined),
    };
  }
  async function openRequirementActions(visit: WorkflowAppointment, req: Requirement) {
    const context = { appointment: visit, requirement: req };
    const selection = ++requirementSelection.current;
    setError('');
    setSecureFileUrl('');
    setRequirementAction(context);
    const target = requirementDocument(context);
    if (!can('documentsRead') || !target.documentId) {
      return;
    }
    setRequirementLoading(true);
    try {
      const document = await adapter.detail<WorkflowDocument>(
        `documents/${target.documentId}`,
        lifetime.current?.signal,
      );
      if (!active.current || selection !== requirementSelection.current) {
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
      updateActiveSnapshot((current) =>
        current
          ? normalizeSnapshot({
              ...current,
              documents: [...current.documents.filter((item) => item.id !== document.id), document],
            })
          : current,
      );
    } catch (cause) {
      if (active.current && selection === requirementSelection.current) {
        setError(
          cause instanceof WorkflowInputError
            ? cause.message
            : uiError(cause, 'workflow.text.theDocumentCouldNotBeOpenedPleaseTryAgain'),
        );
      }
    } finally {
      if (active.current && selection === requirementSelection.current) {
        setRequirementLoading(false);
      }
    }
  }
  function chooseRequirementAction(next: OpenModal) {
    closeRequirementActions();
    setModal(next);
  }
  const requirementTarget = requirementAction ? requirementDocument(requirementAction) : null;
  const requirementFile =
    requirementTarget?.document && requirementTarget.versionId
      ? docVersion(requirementTarget.document, requirementTarget.versionId)
      : undefined;
  const requirementActive =
    !!requirementAction &&
    !['cancelled', 'completed', 'no_show'].includes(requirementAction.appointment.status) &&
    !['retired', 'superseded'].includes(requirementAction.requirement.lifecycleState ?? '');
  const requirementWaived =
    requirementAction?.requirement.progressState === 'waived' ||
    requirementAction?.requirement.lifecycleState === 'waived';
  const requirementCanReview =
    requirementActive &&
    !requirementWaived &&
    can('documentsRead') &&
    can('document.review') &&
    requirementFile?.status === 'available' &&
    requirementTarget?.document?.currentVersionId === requirementFile.id &&
    !requirementTarget?.document?.archivedAt;
  const existingRequirementRequest = requirementAction
    ? snapshot?.requests.find(
        (request) =>
          request.patientId === requirementAction.appointment.patientId &&
          ['open', 'partially_completed'].includes(request.state ?? request.status) &&
          request.items?.some((item) => item.requirementId === requirementAction.requirement.id),
      )
    : undefined;
  const hasRequirementActions = (req: Requirement) =>
    can('documentsRead') ||
    can('document.upload') ||
    can('request.send') ||
    can('requirement.waive', req) ||
    can('document.review');
  function localInstant(value: string, zone: string) {
    try {
      return instantFromLocal(value, zone);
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
  async function submitModal(values: Values, file: File | null, key: string) {
    if (!modal || !snapshot) {
      return;
    }
    const m = modal;
    const reason = values.reason?.trim();
    if (
      ['archive', 'restore', 'waiver', 'revoke', 'request-cancel'].includes(m.kind) &&
      (reason?.length ?? 0) > 80
    ) {
      throw new WorkflowInputError(t('workflow.text.keepTheReasonTo80CharactersOrFewer'));
    }
    if (m.kind === 'patient') {
      const payload = {
        firstName: values.firstName.trim(),
        lastName: values.lastName.trim(),
        email: values.email.trim() || null,
        phone: values.phone.trim() || null,
        dateOfBirth: values.dateOfBirth || null,
      };
      const result = (await perform(
        `patients${m.patient ? `/${m.patient.id}` : ''}`,
        payload,
        m.patient,
        m.patient ? 'PATCH' : undefined,
        key,
      )) as WorkflowPatient;
      if (!m.patient && result?.id) {
        setPatientId(result.id);
      }
    }
    if (m.kind === 'booking') {
      const scheduledAt = localInstant(values.scheduledAt, zone);
      const durationMinutes = Number(values.durationMinutes);
      const payload = {
        patientId: values.patientId,
        providerId: values.providerId || null,
        visitTypeId: values.visitTypeId || null,
        scheduledAt,
        endsAt: new Date(Date.parse(scheduledAt) + durationMinutes * 60000).toISOString(),
        reason: reason || null,
      };
      await perform(
        `appointments${m.appointment ? `/${m.appointment.id}` : ''}`,
        payload,
        m.appointment,
        m.appointment ? 'PATCH' : undefined,
        key,
      );
    }
    if (m.kind === 'reconcile' && m.appointment) {
      if (values.apply !== 'yes') {
        throw new WorkflowInputError(
          t('workflow.text.confirmThatYouWantToReplaceThisVisitSRequirementSnapshot'),
        );
      }
      await perform(
        `appointments/${m.appointment.id}/requirements/reconciliation`,
        { apply: true },
        m.appointment,
        undefined,
        key,
      );
    }
    if (m.kind === 'evidence' && m.requirement) {
      await perform(
        `requirements/${m.requirement.id}/evidence`,
        { documentVersionId: values.documentVersionId },
        m.requirement,
        undefined,
        key,
      );
    }
    if (m.kind === 'cancel' && m.appointment) {
      await perform(
        `appointments/${m.appointment.id}/cancellation`,
        { reasonCode: values.reasonCode, note: reason },
        m.appointment,
        undefined,
        key,
      );
    }
    if (m.kind === 'upload') {
      if (!file) {
        throw new WorkflowInputError(t('workflow.text.chooseAFileToUpload'));
      }
      if (!file.size || file.size > 10 * 1024 * 1024) {
        throw new WorkflowInputError(t('workflow.text.chooseANonemptyFileSmallerThan10MB'));
      }
      if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) {
        throw new WorkflowInputError(t('workflow.text.chooseAPDFJPEGOrPNGFile'));
      }
      const result = (await adapter.upload(
        values.patientId,
        file,
        {
          documentTypeId: values.documentTypeId,
          existingDocumentId: m.document?.id,
          baseVersionId:
            m.document?.currentVersionId ?? docVersion(m.document ?? { id: '', patientId: '' })?.id,
          ...(m.requirement ? { requirementId: m.requirement.id } : {}),
        },
        key,
        lifetime.current?.signal,
      )) as { state?: string; promotion?: string };
      if (result.promotion === 'requires_resolution') {
        setProcessingNotice(
          t(
            'workflow.text.yourFilePassedSafetyChecksButAnotherVersionChangedInTheMeantimeOpenItsVersionHistoryAndSelectMakeCurrentToResolveTheConflict',
          ),
        );
      }
      if (result.state === 'quarantined') {
        setProcessingNotice(
          t(
            'workflow.text.theFileWasReceivedButSafetyChecksCouldNotFinishItRemainsQuarantinedAndCannotBeReviewedContactYourAdministratorToRestoreScanning',
          ),
        );
      }
    }
    if (m.kind === 'review' && m.document) {
      const version = docVersion(m.document, m.versionId);
      if (version?.review && !reason) {
        throw new WorkflowInputError(
          t('workflow.text.addANoteExplainingWhyYouAreCorrectingThisReview'),
        );
      }
      if (!version) {
        throw new WorkflowInputError(t('workflow.text.thereIsNoFileAvailableToReview'));
      }
      await perform(
        `document-versions/${version.id}/reviews`,
        {
          decision: values.decision,
          ...(values.decision === 'replacement_required'
            ? { reasonCode: 'replacement_required' }
            : version.review
              ? { reasonCode: 'staff_correction' }
              : {}),
          note: reason,
          ...(version.review?.id ? { supersedesReviewId: version.review.id } : {}),
          expectedDocumentRevision: m.document.revision ?? m.document.concurrency?.revision ?? 1,
          requirementIds: (values.requirementIds ?? '').split(',').filter(Boolean),
        },
        undefined,
        undefined,
        key,
      );
    }
    if (['archive', 'restore'].includes(m.kind) && m.document) {
      await perform(
        `documents/${m.document.id}/${m.kind}`,
        { reasonCode: reason },
        m.document,
        undefined,
        key,
      );
    }
    if (['waiver', 'revoke'].includes(m.kind) && m.requirement) {
      await perform(
        `requirements/${m.requirement.id}/${m.kind === 'waiver' ? 'waiver' : 'waiver-revocation'}`,
        { reasonCode: reason },
        m.requirement,
        undefined,
        key,
      );
    }
    if (m.kind === 'request') {
      const person = snapshot.patients.find((p) => p.id === values.patientId);
      const selected = values.documentTypeIds?.split(',').filter(Boolean) ?? [];
      if (!selected.length) {
        throw new WorkflowInputError(t('workflow.text.chooseAtLeastOneVisitRequirementToRequest'));
      }
      if (
        values.purpose === 'signature' &&
        (!values.sourceDocumentVersionId || selected.length !== 1)
      ) {
        throw new WorkflowInputError(
          t('workflow.text.selectOneRequirementAndAPreparedSourceDocumentForSigning'),
        );
      }
      const result = (await perform(
        'requests',
        {
          patientId: values.patientId,
          appointmentId: values.appointmentId || null,
          purpose: values.purpose,
          recipient: {
            name: patientName(person),
            channel: 'email',
            address: values.recipientEmail,
          },
          dueAt: values.dueAt ? localInstant(`${values.dueAt}T17:00`, zone) : null,
          expiresAt: values.expiresAt ? localInstant(`${values.expiresAt}T23:59`, zone) : null,
          items: selected.map((requirementId) => ({
            requirementId,
            ...(values.purpose === 'signature'
              ? { sourceDocumentVersionId: values.sourceDocumentVersionId }
              : {}),
          })),
        },
        undefined,
        undefined,
        key,
      )) as { localReviewPath?: string };
      if (result?.localReviewPath?.startsWith('/patient-workflow#')) {
        setLocalPatientLink(result.localReviewPath);
      }
    }
    if (m.kind === 'request-cancel' && m.request) {
      await perform(
        `requests/${m.request.id}/cancellation`,
        { reasonCode: reason },
        m.request,
        undefined,
        key,
      );
    }
    if (m.kind === 'template') {
      const fields = JSON.parse(values.templateFields ?? '[]') as TemplateField[];
      if (fields.some((f) => !f.label.trim())) {
        throw new WorkflowInputError(t('workflow.text.giveEveryFieldALabel'));
      }
      const payload = {
        title: values.title.trim(),
        documentTypeId: values.documentTypeId,
        content: values.content,
        fieldSchema: fields,
      };
      if (m.template) {
        await perform(
          `templates/${m.template.id}/versions`,
          { content: payload.content, fieldSchema: fields },
          m.template,
          undefined,
          key,
        );
      } else {
        await perform('templates', payload, undefined, undefined, key);
      }
    }
    if (m.kind === 'prepare' && m.template) {
      const version = m.template.versions?.find((v) => v.id === m.template!.publishedVersionId);
      if (!version) {
        throw new WorkflowInputError(
          t('workflow.text.publishATemplateBeforePreparingAPatientDocument'),
        );
      }
      await perform(
        `templates/${m.template.id}/preparations`,
        {
          patientId: values.patientId,
          templateVersionId: version.id,
          answers: Object.fromEntries(
            Object.entries(values)
              .filter(([name]) => name.startsWith('answer_'))
              .map(([name, value]) => [
                name.slice(7),
                (Array.isArray(version.fieldSchema)
                  ? (version.fieldSchema as TemplateField[])
                  : (version.fields ?? [])
                ).find((f) => f.key === name.slice(7))?.type === 'checkbox'
                  ? value === 'true'
                  : value,
              ]),
          ),
        },
        m.template,
        undefined,
        key,
      );
    }
    if (!active.current) {
      return;
    }
    setModal(null);
    setReload((r) => r + 1);
    setToast(
      m.kind === 'upload'
        ? t('workflow.text.fileReceivedCheckTheDocumentSProcessingStatusBeforeReview')
        : m.kind === 'prepare'
          ? t('workflow.text.documentPreparedForStaffReview')
          : m.kind === 'request'
            ? t('workflow.text.requestSavedCheckItsDeliveryStatusBelow')
            : t('workflow.text.changesSaved'),
    );
  }
  function documentsList(records: WorkflowDocument[]) {
    return records.length ? (
      <div className="wf-records">
        {records.map((doc) => (
          <div className="wf-document-row" key={doc.id}>
            <button
              className="wf-record-main"
              onClick={() => {
                setError('');
                setSecureFileUrl('');
                setDocumentId(doc.id);
              }}
            >
              <span className="wf-file-icon" aria-hidden="true">
                ▤
              </span>
              <span>
                <strong>{doc.title ?? doc.name ?? t('workflow.text.document')}</strong>
                <small>
                  {patientName(snapshot?.patients.find((p) => p.id === doc.patientId))} ·{' '}
                  {docVersion(doc)?.originalFilename ??
                    docVersion(doc)?.fileName ??
                    t('workflow.text.preparedDocument')}
                </small>
              </span>
            </button>
            <Badge
              tone={
                documentState(doc) === 'rejected'
                  ? 'attention'
                  : documentState(doc) === 'accepted'
                    ? 'success'
                    : 'neutral'
              }
            >
              {pretty(documentState(doc))}
            </Badge>
            <button
              className="wf-link"
              onClick={() => {
                setError('');
                setSecureFileUrl('');
                setDocumentId(doc.id);
              }}
            >
              {t('workflow.text.open')}
              <span aria-hidden="true">↗</span>
            </button>
          </div>
        ))}
      </div>
    ) : (
      <Empty title={t('workflow.text.aClearDocumentTray')}>
        {t('workflow.text.documentsWillAppearHereWhenTheyReUploadedOrPrepared')}
      </Empty>
    );
  }

  const visitDetails = snapshot ? (
    <aside className="wf-detail-panel">
      {appointment ? (
        <>
          <div className="wf-section-head">
            <h2>{t('workflow.text.visitDetails')}</h2>
            <button
              aria-label={t('workflow.text.closeAppointmentDetails')}
              className="wf-link"
              onClick={() => setAppointmentId(null)}
            >
              ×
            </button>
          </div>
          <h3>
            {patientName(
              snapshot.patients.find((p) => p.id === appointment.patientId) ?? appointment.patient,
            )}
          </h3>
          <p>{dateTime(appointment.scheduledAt, zone, true)}</p>
          <ReadinessStrip appointment={appointment} />
          {appointment.requirements?.map((req) => (
            <div className="wf-check-row" key={req.id}>
              <span aria-hidden="true">
                {['satisfied', 'waived'].includes(req.progressState ?? '') ? '✓' : '○'}
              </span>
              <div>
                <strong>{req.labelSnapshot ?? req.label ?? req.name}</strong>
                <small>{pretty(req.progressState ?? req.state ?? req.status)}</small>
              </div>
              {hasRequirementActions(req) && (
                <button
                  className="wf-link"
                  aria-label={t('workflow.labels.actionsFor', {
                    document:
                      req.labelSnapshot ??
                      req.label ??
                      req.name ??
                      t('workflow.text.visitDocument'),
                  })}
                  aria-haspopup="dialog"
                  disabled={busy}
                  onClick={() => void openRequirementActions(appointment, req)}
                >
                  {t('workflow.text.actions')}
                  <span aria-hidden="true">→</span>
                </button>
              )}
            </div>
          ))}
          <div className="wf-actions wf-detail-actions">
            {can('requirementsManage') && (
              <button
                className="wf-button"
                onClick={() => setModal({ kind: 'reconcile', appointment })}
              >
                {t('workflow.text.updateChecklist')}
              </button>
            )}
            <button className="wf-button" onClick={() => openPatient(appointment.patientId)}>
              {t('workflow.text.viewPatient')}
            </button>
            {can('appointment.update', appointment) &&
              !['cancelled', 'completed', 'no_show'].includes(appointment.status) && (
                <>
                  <button
                    className="wf-button"
                    onClick={() => setModal({ kind: 'booking', appointment })}
                  >
                    {t(
                      view === 'Schedule'
                        ? 'workflow.today.reschedule'
                        : 'workflow.text.editAppointment',
                    )}
                  </button>
                  <label className="wf-field">
                    {t('workflow.text.visitStatus')}
                    <select
                      value={appointment.status}
                      disabled={busy}
                      onChange={(e) =>
                        void quickAction(
                          `appointments/${appointment.id}/status`,
                          { status: e.target.value },
                          appointment,
                          t('workflow.text.visitStatusUpdated'),
                        )
                      }
                    >
                      {Array.from(
                        new Set([
                          appointment.status,
                          ...((
                            {
                              scheduled: ['confirmed', 'checked_in', 'no_show'],
                              confirmed: ['checked_in', 'no_show'],
                              checked_in: ['in_progress'],
                              in_progress: ['completed'],
                            } as Record<string, string[]>
                          )[appointment.status] ?? []),
                        ]),
                      ).map((status) => (
                        <option key={status} value={status}>
                          {pretty(status)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {['scheduled', 'confirmed'].includes(appointment.status) && (
                    <button
                      className="wf-link wf-danger"
                      onClick={() => setModal({ kind: 'cancel', appointment })}
                    >
                      {t('workflow.text.cancelAppointment')}
                    </button>
                  )}
                </>
              )}
          </div>
        </>
      ) : (
        <>
          <div className="wf-section-head">
            <h2>{t('workflow.text.aLittleAttention')}</h2>
            <Badge>
              {formatNumber(
                snapshot.summary?.openWorkItems ??
                  snapshot.workItems.filter((w) => w.state !== 'completed').length,
              )}
            </Badge>
          </div>
          {snapshot.workItems
            .filter((w) => !['completed', 'cancelled'].includes(w.state ?? w.status ?? ''))
            .map((work) => (
              <article className="wf-task" key={work.id}>
                <Badge tone={work.priority === 'high' ? 'attention' : 'neutral'}>
                  {pretty(work.kind)}
                </Badge>
                <h3>
                  {adapter.preview && work.title === 'Review Alex’s insurance card'
                    ? t('workflow.demo.reviewInsurance')
                    : adapter.preview && work.title === 'Collect Sam’s consent'
                      ? t('workflow.demo.collectConsent')
                      : (work.title ?? pretty(work.kind))}
                </h3>
                <p>{patientName(snapshot.patients.find((p) => p.id === work.patientId))}</p>
                <button
                  className="wf-link"
                  onClick={() => {
                    if (work.documentId) {
                      navigate('Documents');
                      setDocumentId(work.documentId);
                    } else if (work.patientId) {
                      openPatient(work.patientId);
                    }
                  }}
                >
                  {t('workflow.text.takeALook')}
                </button>
                {can('workManage') && currentUserId && (
                  <button
                    className="wf-link"
                    disabled={busy}
                    onClick={() =>
                      void quickAction(
                        `work-items/${work.id}/assignment`,
                        {
                          assigneeUserId:
                            work.assigneeUserId === currentUserId ? null : currentUserId,
                        },
                        work,
                        t('workflow.text.workAssignmentUpdated'),
                      )
                    }
                  >
                    {work.assigneeUserId === currentUserId
                      ? t('workflow.text.removeMyAssignment')
                      : t('workflow.text.assignToMe')}
                  </button>
                )}
              </article>
            ))}
          {!snapshot.workItems.length && (
            <Empty title={t('workflow.text.youReAllCaughtUp')}>
              {t('workflow.text.newWorkWillAppearHereAsItArrives')}
            </Empty>
          )}
          {moreButton('workItems')}
        </>
      )}
    </aside>
  ) : null;
  const navigationItems = staffNavigation(t, locale, false, true);
  const content = (
    <>
      {!studioOpen && (
        <div className="wf-page-head">
          <div>
            <p className="wf-eyebrow">
              {view === 'Manager' || view === 'Insurance'
                ? t(`workflow.navigation.${view.toLowerCase()}`)
                : t('workflow.text.yourFRONTDESKINFOCUS')}
            </p>
            <h1>
              {view === 'Communications' || view === 'Notifications'
                ? navLabel(view)
                : view === 'Manager'
                  ? t('workflow.insurance.managerTitle')
                  : view === 'Insurance'
                    ? t('workflow.insurance.queue')
                    : view === 'Today'
                      ? t('workflow.navigation.today')
                      : view === 'Schedule'
                        ? t('workflow.navigation.schedule')
                        : view === 'Patients'
                          ? patient
                            ? patientName(patient)
                            : t('workflow.text.peopleFirstAlways')
                          : view === 'Documents'
                            ? t('workflow.text.paperworkInItsPlace')
                            : t('workflow.text.aHeadStartOnTheDetails')}
            </h1>
            <p>
              {view === 'Communications' || view === 'Notifications'
                ? communicationText(locale, `${view.toLowerCase()}Hint`)
                : view === 'Manager'
                  ? t('workflow.insurance.managerSubtitle')
                  : view === 'Insurance'
                    ? t('workflow.insurance.queueHint')
                    : view === 'Today'
                      ? t('workflow.today.subtitle')
                      : view === 'Schedule'
                        ? t('workflow.today.plannerSubtitle')
                        : view === 'Patients'
                          ? t('workflow.text.theRightDetailsReadyWhenYouNeedThem')
                          : view === 'Documents'
                            ? t('workflow.text.collectReviewAndKeepEveryVersionConnected')
                            : t('workflow.text.reusableFormsForAMoreFamiliarWelcome')}
            </p>
          </div>
          <div className="wf-actions">
            {can('patient.create') && (
              <button className="wf-button" onClick={() => setModal({ kind: 'patient' })}>
                {t('workflow.text.newPatient')}
              </button>
            )}
            {can('appointment.create') && (
              <button
                className="wf-button wf-primary"
                onClick={() => setModal({ kind: 'booking', patientId: patient?.id })}
              >
                {t('workflow.text.bookAppointment')}
              </button>
            )}
          </div>
        </div>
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
              snapshotDenied.current = false;
              setError('');
              setReload((r) => r + 1);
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
                onChanged={() => setReload((value) => value + 1)}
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
                  setReload((value) => value + 1);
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
              onDateChange={setDate}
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
              onAdvance={(visit, status) =>
                void quickAction(
                  `appointments/${visit.id}/status`,
                  { status },
                  visit,
                  t('workflow.text.visitStatusUpdated'),
                )
              }
              onRefresh={() => setReload((value) => value + 1)}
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
                loading={scheduleState.loading || (!scheduleSnapshot && !scheduleState.error)}
                error={scheduleState.error}
                busy={busy}
                canBook={can('appointment.create')}
                onDateChange={(value) => {
                  setAppointmentId(null);
                  setDate(value);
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
              {scheduleState.error && (
                <button
                  type="button"
                  className="wf-button"
                  onClick={() => setReload((value) => value + 1)}
                >
                  {t('workflow.text.refreshRecords')}
                </button>
              )}
              {scheduleSnapshot && appointment && (
                <div className="wf-planner-visit-detail">{visitDetails}</div>
              )}
            </>
          )}
          {view === 'Patients' && (
            <>
              <div className="wf-toolbar">
                <label className="wf-search">
                  {t('workflow.text.findAPatient')}
                  <input
                    type="search"
                    placeholder={t('workflow.text.searchPatientsByNameEmailOrPhone')}
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPatientId(null);
                    }}
                  />
                </label>
                {patient && (
                  <button className="wf-link" onClick={() => setPatientId(null)}>
                    {t('workflow.text.allPatients')}
                  </button>
                )}
              </div>
              {!patient ? (
                <div className="wf-records">
                  {matchingPatients.length ? (
                    matchingPatients.map((person) => (
                      <button
                        className="wf-patient-row"
                        key={person.id}
                        onClick={() => {
                          setPatientId(person.id);
                          setTab('Readiness');
                        }}
                      >
                        <span className="wf-avatar">
                          {person.firstName[0]}
                          {person.lastName[0]}
                        </span>
                        <span>
                          <strong>{patientName(person)}</strong>
                          <small>
                            {person.email ?? person.phone ?? t('workflow.text.noContactDetails')}
                          </small>
                        </span>
                        <span className="wf-muted">{t('workflow.text.viewProfile')}</span>
                      </button>
                    ))
                  ) : (
                    <Empty title={t('workflow.text.noPatientsFound')}>
                      {t('workflow.text.tryAnotherSearchOrCreateANewPatient')}
                    </Empty>
                  )}
                  {moreButton('patients')}
                </div>
              ) : (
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
                        <button
                          className="wf-button"
                          onClick={() => setModal({ kind: 'patient', patient })}
                        >
                          {t('workflow.text.editContact')}
                        </button>
                      )}
                      {can('document.upload') && (
                        <button
                          className="wf-button"
                          onClick={() => setModal({ kind: 'upload', patientId: patient.id })}
                        >
                          {t('workflow.text.uploadDocument')}
                        </button>
                      )}
                      {can('request.send') && (
                        <button
                          className="wf-button wf-primary"
                          onClick={() => setModal({ kind: 'request', patientId: patient.id })}
                        >
                          {t('workflow.text.requestDocuments')}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="wf-filters" aria-label={t('workflow.text.patientSections')}>
                    {[
                      'Readiness',
                      'Documents',
                      'Requests',
                      ...(can('activity.read') ? ['Activity'] : []),
                    ].map((name) => (
                      <button
                        key={name}
                        aria-pressed={tab === name}
                        onClick={() => {
                          setTab(name);
                          setDocumentId(null);
                          setFilter('all');
                        }}
                      >
                        {t(`workflow.navigation.${name.toLowerCase()}`)}
                      </button>
                    ))}
                  </div>
                  {tab === 'Readiness' &&
                    (snapshot.appointments.filter(
                      (a) =>
                        a.patientId === patient.id &&
                        !['cancelled', 'completed'].includes(a.status),
                    ).length ? (
                      snapshot.appointments
                        .filter(
                          (a) =>
                            a.patientId === patient.id &&
                            !['cancelled', 'completed'].includes(a.status),
                        )
                        .map((visit) => (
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
                              <div className="wf-check-row" key={req.id}>
                                <span aria-hidden="true">
                                  {['satisfied', 'waived'].includes(req.progressState ?? '')
                                    ? '✓'
                                    : '○'}
                                </span>
                                <div>
                                  <strong>{req.labelSnapshot ?? req.label}</strong>
                                  <small>
                                    {pretty(req.progressState ?? req.state)}
                                    {req.reason ? ` · ${pretty(req.reason)}` : ''}
                                  </small>
                                </div>
                                {hasRequirementActions(req) && (
                                  <button
                                    className="wf-link"
                                    aria-label={t('workflow.labels.actionsFor', {
                                      document:
                                        req.labelSnapshot ??
                                        req.label ??
                                        t('workflow.text.visitDocument'),
                                    })}
                                    aria-haspopup="dialog"
                                    disabled={busy}
                                    onClick={() => void openRequirementActions(visit, req)}
                                  >
                                    {t('workflow.text.actions')}
                                    <span aria-hidden="true">→</span>
                                  </button>
                                )}
                              </div>
                            ))}
                          </section>
                        ))
                    ) : (
                      <Empty title={t('workflow.text.readyForTheNextChapter')}>
                        {t('workflow.text.thisPatientHasNoUpcomingAppointments')}
                      </Empty>
                    ))}
                  {tab === 'Documents' && (
                    <>
                      <div className="wf-filters">
                        <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
                          {t('workflow.text.activeDocuments')}
                        </button>
                        <button
                          aria-pressed={filter === 'archived'}
                          onClick={() => setFilter('archived')}
                        >
                          {t('workflow.text.archived')}
                        </button>
                      </div>
                      {documentsList(docs)}
                      {moreButton('documents')}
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
                      onChanged={() => setReload((value) => value + 1)}
                    />
                  )}
                  {tab === 'Requests' && (
                    <RequestCards
                      requests={snapshot.requests.filter((r) => r.patientId === patient.id)}
                      zone={zone}
                      canSend={can('request.send')}
                      busy={busy}
                      onAction={(path, body, record, message) =>
                        void quickAction(path, body, record, message)
                      }
                      onCancel={(request) => setModal({ kind: 'request-cancel', request })}
                    />
                  )}
                  {tab === 'Activity' && (
                    <ol className="wf-activity">
                      {activity.length ? (
                        activity.map((event) => (
                          <li key={event.id}>
                            <strong>
                              {adapter.preview &&
                              event.summary === 'Synthetic insurance card added for staff review'
                                ? t('workflow.demo.activityAdded')
                                : adapter.preview && event.summary === 'Synthetic preview change'
                                  ? t('workflow.demo.activityChanged')
                                  : (event.summary ?? workflowActivity(locale, event.action))}
                            </strong>
                            <small>
                              {adapter.preview && event.actorLabel === 'Demo staff'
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
                  )}
                </>
              )}
            </>
          )}
          {view === 'Documents' && (
            <>
              <div className="wf-toolbar">
                <label className="wf-search">
                  {t('workflow.text.findADocument')}
                  <input
                    type="search"
                    value={search}
                    placeholder={t('workflow.text.searchLoadedDocumentsOrPatients')}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
                {can('document.upload') && (
                  <button
                    className="wf-button wf-primary"
                    onClick={() => setModal({ kind: 'upload' })}
                  >
                    {t('workflow.text.uploadDocumentLabel')}
                  </button>
                )}
              </div>
              <div className="wf-filters">
                {[
                  ['all', t('workflow.text.allDocuments')],
                  ['review', t('workflow.text.needsReview')],
                  ['archived', t('workflow.text.archived')],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    aria-pressed={filter === value}
                    onClick={() => setFilter(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {documentsList(docs)}
              {moreButton('documents')}
            </>
          )}
          {view === 'Templates' && studioOpen && (
            <FormsStudio
              key={studioTemplate?.id ?? 'new'}
              initialTab={studioTab}
              adapter={adapter}
              snapshot={snapshot}
              template={studioTemplate}
              canManage={can('configuration.manage')}
              onChanged={() => setReload((r) => r + 1)}
              onClose={() => {
                setStudioOpen(false);
                setStudioDirty(false);
              }}
              onDirtyChange={setStudioDirty}
            />
          )}
          {view === 'Templates' && !studioOpen && (
            <>
              {can('configuration.manage') && (
                <WorkflowSetup
                  snapshot={snapshot}
                  adapter={adapter}
                  onChanged={() => setReload((r) => r + 1)}
                />
              )}
              <div className="wf-actions">
                {moreButton('providers')}
                {moreButton('visitTypes')}
                {moreButton('documentTypes')}
              </div>
              <div className="wf-section-head">
                <h2>{t('workflow.text.practiceTemplates')}</h2>
                {can('configuration.manage') && (
                  <div className="wf-actions">
                    <button className="wf-button" onClick={() => setModal({ kind: 'template' })}>
                      {t('workflow.text.newTemplate')}
                    </button>
                    <button className="wf-button wf-primary" onClick={() => openStudio(null)}>
                      ＋ {t('workflow.studio.new')}
                    </button>
                  </div>
                )}
              </div>
              {snapshot.templates.length ? (
                <div className="wf-template-grid">
                  {snapshot.templates.map((template) => (
                    <button
                      key={template.id}
                      className="wf-template-card"
                      onClick={() => {
                        setError('');
                        setTemplateId(template.id);
                      }}
                    >
                      <span aria-hidden="true">▧</span>
                      <Badge tone={template.publishedVersionId ? 'success' : 'neutral'}>
                        {template.publishedVersionId
                          ? t('workflow.text.published')
                          : t('workflow.text.draft')}
                      </Badge>
                      <h3>{template.name ?? template.title}</h3>
                      <p>
                        {snapshot.documentTypes.find((d) => d.id === template.documentTypeId)
                          ?.name ?? t('workflow.text.documentTemplate')}
                      </p>
                      <span className="wf-link">{t('workflow.text.openTemplate')}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <Empty title={t('workflow.text.buildAFamiliarWelcome')}>
                  {t('workflow.text.createATemplateForDocumentsYourPracticeUsesRegularly')}
                </Empty>
              )}
              {moreButton('templates')}
            </>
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
        <Modal
          title={
            requirementAction.requirement.labelSnapshot ??
            requirementAction.requirement.label ??
            t('workflow.text.visitDocumentLabel')
          }
          description={`${patientName(snapshot.patients.find((person) => person.id === requirementAction.appointment.patientId))} · ${pretty(requirementAction.requirement.progressState ?? requirementAction.requirement.state)}`}
          busy={busy}
          onClose={() => !busy && closeRequirementActions()}
        >
          <div className="wf-modal-content">
            {error && (
              <div className="wf-notice wf-error" role="alert">
                {localizeNotice(t, error)}
              </div>
            )}
            {requirementLoading && (
              <AccessLoading label={t('workflow.text.checkingTheLatestDocumentVersion')} panel />
            )}
            {secureFileUrl && (
              <a
                className="wf-button wf-primary"
                href={secureFileUrl}
                target="_blank"
                rel="noreferrer"
              >
                {t('workflow.text.openSecureFile')}
              </a>
            )}
            <div className="wf-action-menu">
              {requirementCanReview && (
                <button
                  className="wf-action-option"
                  disabled={busy || requirementLoading}
                  onClick={() =>
                    chooseRequirementAction({
                      kind: 'review',
                      document: requirementTarget!.document!,
                      versionId: requirementFile!.id,
                      appointment: requirementAction.appointment,
                      requirement: requirementAction.requirement,
                    })
                  }
                >
                  <strong>{t('workflow.text.reviewReceivedDocument')}</strong>
                  <span>
                    {t('workflow.text.acceptThisVersionOrMarkItAsNeedingAReplacementForThisVisit')}
                  </span>
                </button>
              )}
              {can('documentsRead') &&
                requirementTarget?.document &&
                requirementFile?.status === 'available' &&
                !requirementTarget.document.archivedAt && (
                  <button
                    className="wf-action-option"
                    disabled={busy || requirementLoading}
                    onClick={() =>
                      void viewDocument({
                        ...requirementTarget.document!,
                        candidateVersion: requirementFile,
                      })
                    }
                  >
                    <strong>
                      {requirementAction.requirement.progressState === 'satisfied'
                        ? t('workflow.text.viewAcceptedEvidence')
                        : t('workflow.text.viewReceivedDocument')}
                    </strong>
                    <span>{t('workflow.text.prepareASecureViewOfTheExactLinkedFile')}</span>
                  </button>
                )}
              {can('documentsRead') &&
                requirementTarget?.document &&
                (!requirementCanReview || requirementTarget.document.candidateVersionId) && (
                  <button
                    className="wf-action-option"
                    disabled={busy || requirementLoading}
                    onClick={() => {
                      setDocumentId(requirementTarget.document!.id);
                      setSecureFileUrl('');
                      closeRequirementActions();
                    }}
                  >
                    <strong>{t('workflow.text.openVersionHistory')}</strong>
                    <span>
                      {t(
                        'workflow.text.inspectProcessingReviewsAndAnyVersionThatNeedsToBeMadeCurrent',
                      )}
                    </span>
                  </button>
                )}
              {can('documentsRead') && !requirementTarget?.document && !requirementLoading && (
                <button
                  className="wf-action-option"
                  disabled={busy}
                  onClick={() => {
                    openPatient(requirementAction.appointment.patientId);
                    setTab('Documents');
                    closeRequirementActions();
                  }}
                >
                  <strong>{t('workflow.text.openPatientDocuments')}</strong>
                  <span>{t('workflow.text.findAndReviewTheDocumentThatBelongsToThisPatient')}</span>
                </button>
              )}
              {requirementActive && !requirementWaived && can('document.upload') && (
                <button
                  className="wf-action-option"
                  disabled={busy || requirementLoading}
                  onClick={() =>
                    chooseRequirementAction({
                      kind: 'upload',
                      patientId: requirementAction.appointment.patientId,
                      appointment: requirementAction.appointment,
                      requirement: requirementAction.requirement,
                      document: requirementTarget?.document?.archivedAt
                        ? undefined
                        : requirementTarget?.document,
                    })
                  }
                >
                  <strong>
                    {requirementTarget?.document && !requirementTarget.document.archivedAt
                      ? t('workflow.text.uploadAReplacement')
                      : t('workflow.text.uploadADocument')}
                  </strong>
                  <span>
                    {t(
                      'workflow.text.addAFileForThisRequirementSafetyChecksAndReviewRemainRequired',
                    )}
                  </span>
                </button>
              )}
              {requirementActive && !requirementWaived && can('request.send') && (
                <button
                  className="wf-action-option"
                  disabled={busy}
                  onClick={() => {
                    if (existingRequirementRequest) {
                      openPatient(requirementAction.appointment.patientId);
                      setTab('Requests');
                      closeRequirementActions();
                    } else {
                      chooseRequirementAction({
                        kind: 'request',
                        patientId: requirementAction.appointment.patientId,
                        appointment: requirementAction.appointment,
                        requirement: requirementAction.requirement,
                      });
                    }
                  }}
                >
                  <strong>
                    {existingRequirementRequest
                      ? t('workflow.text.viewOpenPatientRequest')
                      : t('workflow.text.requestFromPatient')}
                  </strong>
                  <span>
                    {existingRequirementRequest
                      ? t('workflow.text.checkDeliveryRemindThePatientOrManageTheExistingRequest')
                      : t(
                          'workflow.text.askThePatientToProvideThisVisitDocumentThroughASecureRequest',
                        )}
                  </span>
                </button>
              )}
              {requirementActive &&
                !requirementWaived &&
                can('documentsRead') &&
                can('document.review') &&
                requirementAction.requirement.progressState !== 'satisfied' && (
                  <button
                    className="wf-action-option"
                    disabled={busy}
                    onClick={() =>
                      chooseRequirementAction({
                        kind: 'evidence',
                        patientId: requirementAction.appointment.patientId,
                        appointment: requirementAction.appointment,
                        requirement: requirementAction.requirement,
                      })
                    }
                  >
                    <strong>{t('workflow.text.useAnExistingDocument')}</strong>
                    <span>
                      {t('workflow.text.selectEligibleEvidenceAlreadyStoredForThisPatient')}
                    </span>
                  </button>
                )}
              {requirementActive && can('requirement.waive', requirementAction.requirement) && (
                <button
                  className="wf-action-option wf-action-exception"
                  disabled={busy}
                  onClick={() =>
                    chooseRequirementAction({
                      kind: requirementWaived ? 'revoke' : 'waiver',
                      appointment: requirementAction.appointment,
                      requirement: requirementAction.requirement,
                    })
                  }
                >
                  <strong>
                    {requirementWaived
                      ? t('workflow.text.revokeWaiver')
                      : t('workflow.text.waiveRequirement')}
                  </strong>
                  <span>
                    {requirementWaived
                      ? t('workflow.text.requireThisDocumentAgainAndRecordTheReason')
                      : t(
                          'workflow.text.recordAReasonThisVisitCanProceedWithoutTheRequiredDocument',
                        )}
                  </span>
                </button>
              )}
            </div>
            <footer className="wf-dialog-footer">
              <button
                className="wf-button"
                type="button"
                disabled={busy}
                onClick={closeRequirementActions}
              >
                {t('workflow.text.close')}
              </button>
            </footer>
          </div>
        </Modal>
      )}
      {snapshot && selectedDocument && (
        <Modal
          title={selectedDocument.title ?? t('workflow.text.document')}
          description={t('workflow.document.historyDescription', {
            patient: patientName(
              snapshot.patients.find((p) => p.id === selectedDocument.patientId),
            ),
          })}
          onClose={() => !busy && setDocumentId(null)}
          busy={busy}
        >
          <div className="wf-modal-content">
            {error && (
              <div className="wf-notice wf-error" role="alert">
                {localizeNotice(t, error)}
              </div>
            )}
            <div className="wf-section-head">
              <Badge>{pretty(documentState(selectedDocument))}</Badge>
              <span className="wf-muted">
                {t('workflow.document.revision', {
                  revision: formatNumber(selectedDocument.revision ?? 1),
                })}
              </span>
            </div>
            <div className="wf-document-preview">
              <span aria-hidden="true">▤</span>
              <h3>
                {docVersion(selectedDocument)?.originalFilename ??
                  docVersion(selectedDocument)?.fileName ??
                  t('workflow.text.preparedDocument')}
              </h3>
              <p>{t('workflow.text.openTheSecurelyStoredFileToReviewItsContents')}</p>
              <button
                className="wf-button"
                disabled={
                  busy ||
                  !docVersion(selectedDocument) ||
                  ['processing', 'quarantined', 'rejected_scan', 'reserved'].includes(
                    docVersion(selectedDocument)?.status ?? '',
                  )
                }
                onClick={() => void viewDocument(selectedDocument)}
              >
                {t('workflow.text.prepareSecureView')}
              </button>
              {secureFileUrl && (
                <a
                  className="wf-button wf-primary"
                  href={secureFileUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('workflow.text.openDocument')}
                </a>
              )}
            </div>
            <h3>{t('workflow.text.versionHistory')}</h3>
            <ol className="wf-activity">
              {(selectedDocument.versions ?? [docVersion(selectedDocument)].filter(Boolean)).map(
                (version, index) =>
                  version && (
                    <li key={version.id}>
                      <strong>
                        {t('workflow.document.version', {
                          version: formatNumber(version.versionNumber ?? index + 1),
                        })}{' '}
                        ·{' '}
                        {version.originalFilename ??
                          version.fileName ??
                          t('workflow.text.preparedDocument')}
                      </strong>
                      <small>
                        {pretty(
                          version.review?.decision ??
                            version.reviewStatus ??
                            version.status ??
                            'unreviewed',
                        )}{' '}
                        ·{' '}
                        {version.createdAt
                          ? dateTime(version.createdAt, zone, true)
                          : t('workflow.text.storedVersion')}
                      </small>
                      {version.id !== selectedDocument.currentVersionId &&
                        version.status === 'available' &&
                        can('document.upload') &&
                        !selectedDocument.archivedAt && (
                          <button
                            className="wf-link"
                            disabled={busy}
                            onClick={() =>
                              void quickAction(
                                `documents/${selectedDocument.id}/current-version`,
                                {
                                  documentVersionId: version.id,
                                  reasonCode: 'selected_valid_candidate',
                                },
                                selectedDocument,
                                t('workflow.text.currentDocumentVersionUpdated'),
                              )
                            }
                          >
                            {t('workflow.text.makeCurrent')}
                          </button>
                        )}
                    </li>
                  ),
              )}
            </ol>
            {snapshot.relatedPagination?.documentVersions?.[selectedDocument.id]?.hasMore && (
              <button
                className="wf-button"
                disabled={!!pageBusy}
                onClick={() => void loadHistory('documentVersions', selectedDocument.id)}
              >
                {pageBusy ? (
                  <AccessLoading label={t('workflow.text.loading')} inline />
                ) : (
                  t('workflow.text.loadEarlierVersions')
                )}
              </button>
            )}
            <div className="wf-actions">
              {can('document.review', selectedDocument) && !selectedDocument.archivedAt && (
                <button
                  className="wf-button wf-primary"
                  disabled={
                    busy ||
                    !docVersion(selectedDocument) ||
                    selectedDocument.currentVersionId !== docVersion(selectedDocument)?.id ||
                    ['processing', 'quarantined', 'reserved'].includes(
                      docVersion(selectedDocument)?.status ?? '',
                    )
                  }
                  onClick={() => {
                    setDocumentId(null);
                    setModal({
                      kind: 'review',
                      document: selectedDocument,
                      appointment: snapshot.appointments
                        .filter(
                          (a) =>
                            a.patientId === selectedDocument.patientId &&
                            !['cancelled', 'completed', 'no_show'].includes(a.status) &&
                            a.requirements?.some(
                              (r) => r.documentTypeId === selectedDocument.documentTypeId,
                            ),
                        )
                        .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0],
                    });
                  }}
                >
                  {t('workflow.text.reviewThisVersion')}
                </button>
              )}
              {can('document.upload') && !selectedDocument.archivedAt && (
                <button
                  className="wf-button"
                  onClick={() => {
                    setDocumentId(null);
                    setModal({
                      kind: 'upload',
                      patientId: selectedDocument.patientId,
                      document: selectedDocument,
                    });
                  }}
                >
                  {t('workflow.text.uploadReplacement')}
                </button>
              )}
              {can('document.archive', selectedDocument) && (
                <button
                  className="wf-link wf-danger"
                  onClick={() => {
                    setDocumentId(null);
                    setModal({
                      kind: selectedDocument.archivedAt ? 'restore' : 'archive',
                      document: selectedDocument,
                    });
                  }}
                >
                  {selectedDocument.archivedAt
                    ? t('workflow.text.restoreDocument')
                    : t('workflow.text.archiveDocument')}
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
      {snapshot && selectedTemplate && (
        <Modal
          title={selectedTemplate.name ?? selectedTemplate.title ?? t('workflow.text.template')}
          description={t('workflow.text.publishedVersionsArePreservedEditsCreateANewDraft')}
          busy={busy}
          onClose={() => !busy && setTemplateId(null)}
        >
          <div className="wf-modal-content">
            {error && (
              <div className="wf-notice wf-error" role="alert">
                {localizeNotice(t, error)}
              </div>
            )}
            {selectedTemplate.versions?.map((version) => (
              <article className="wf-request" key={version.id}>
                <div className="wf-section-head">
                  <h3>
                    {t('workflow.document.version', {
                      version: formatNumber(version.versionNumber ?? 1),
                    })}
                  </h3>
                  <Badge>{pretty(version.state ?? version.status ?? 'draft')}</Badge>
                </div>
                <p className="wf-prewrap">{version.content}</p>
                {can('configuration.manage', selectedTemplate) && version.state !== 'published' && (
                  <button
                    className="wf-button"
                    disabled={busy}
                    onClick={() =>
                      void quickAction(
                        `templates/${selectedTemplate.id}/publication`,
                        {
                          versionId: version.id,
                          ...(version.schemaVersion === 2
                            ? {
                                expectedDraftRevision:
                                  version.revision ?? version.concurrency?.revision ?? 1,
                              }
                            : {}),
                        },
                        selectedTemplate,
                        t('workflow.text.templatePublished'),
                      )
                    }
                  >
                    {t('workflow.text.publishThisVersion')}
                  </button>
                )}
              </article>
            ))}
            {snapshot.relatedPagination?.templateVersions?.[selectedTemplate.id]?.hasMore && (
              <button
                className="wf-button"
                disabled={!!pageBusy}
                onClick={() => void loadHistory('templateVersions', selectedTemplate.id)}
              >
                {pageBusy ? (
                  <AccessLoading label={t('workflow.text.loading')} inline />
                ) : (
                  t('workflow.text.loadEarlierVersions')
                )}
              </button>
            )}
            <div className="wf-actions">
              <button className="wf-button wf-primary" onClick={() => openStudio(selectedTemplate)}>
                {t('workflow.studio.open')}
              </button>
              {can('configuration.manage', selectedTemplate) && (
                <button
                  className="wf-button"
                  onClick={() => {
                    if (selectedTemplate.versions?.some((version) => version.schemaVersion === 2)) {
                      openStudio(selectedTemplate);
                    } else {
                      setTemplateId(null);
                      setModal({ kind: 'template', template: selectedTemplate });
                    }
                  }}
                >
                  {t('workflow.text.createNewDraft')}
                </button>
              )}
              {can('document.upload') && (
                <button
                  className="wf-button wf-primary"
                  disabled={!selectedTemplate.publishedVersionId}
                  onClick={() => {
                    if (
                      selectedTemplate.versions?.find(
                        (version) => version.id === selectedTemplate.publishedVersionId,
                      )?.schemaVersion === 2
                    ) {
                      openStudio(selectedTemplate, 'signing');
                    } else {
                      setTemplateId(null);
                      setModal({ kind: 'prepare', template: selectedTemplate });
                    }
                  }}
                >
                  {t('workflow.text.prepareForPatient')}
                </button>
              )}
            </div>
          </div>
        </Modal>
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
