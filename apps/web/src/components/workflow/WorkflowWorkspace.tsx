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
import { WorkflowForm } from './workspace/forms/WorkflowForm';
import {
  type OpenModal,
  type PermissionCheck,
  type RequirementContext,
  type Values,
  docVersion,
  requirementDocument,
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
  const { t, locale, direction, uiError } = useI18n();
  const [notificationsVersion, setNotificationsVersion] = useState(0);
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
  const [requirementAction, setRequirementAction] = useState<RequirementContext | null>(null);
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
              onAdvance={changeVisitStatus}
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
                    onChanged={() => setReload((value) => value + 1)}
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
              onChanged={() => setReload((r) => r + 1)}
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
              onChanged={() => setReload((r) => r + 1)}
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
          pageBusy={pageBusy}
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
          pageBusy={pageBusy}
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
