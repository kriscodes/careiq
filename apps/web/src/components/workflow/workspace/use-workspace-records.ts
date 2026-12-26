import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useI18n } from '@/i18n/provider';
import { ApiError } from '@/lib/api/client';
import type { WorkspaceView } from '@/lib/api/practice';
import {
  loadWorkflowSchedule,
  type WorkflowActivity,
  type WorkflowAdapter,
  type WorkflowDocument,
  type WorkflowRecord,
  type WorkflowSnapshot,
} from '@/lib/api/workflow';
import { appointmentWeekDates } from '@/lib/appointment-calendar';
import { practiceDateKey } from '@/lib/today-operations';
import {
  addPage,
  addPatientDetail,
  addVersions,
  type HistoryKind,
  type PatientDetail,
  replaceDocument,
} from './snapshot-updates';
import { permitsView } from './workspace-model';

/**
 * Why records were removed from the screen: the latest permissions exclude the open page, or the
 * server refused the daily records or the weekly schedule.
 */
export type AccessLoss = 'page' | 'records' | 'schedule';

const previewDate = '2026-10-16';
const todayKey = () => new Date().toLocaleDateString('en-CA');
const closedSchedule = {
  key: '',
  data: null as WorkflowSnapshot | null,
  error: '',
  loading: false,
};
const isAccessError = (cause: unknown) =>
  cause instanceof ApiError && [401, 403].includes(cause.status);
const pageResources: Record<string, string> = {
  visitTypes: 'visit-types',
  documentTypes: 'document-types',
  workItems: 'work-items',
};

/**
 * Load and keep the open location's records. Leaving a page or location cancels its requests, late
 * responses are ignored, and losing access removes every record from the screen.
 */
export function useWorkspaceRecords({
  adapter,
  view,
  search,
  patientId,
  showActivity,
  onAccessDenied,
  onLoaded,
  onError,
  onAccessLost,
}: {
  adapter: WorkflowAdapter;
  view: WorkspaceView;
  search: string;
  patientId: string | null;
  showActivity: boolean;
  onAccessDenied?: () => void;
  onLoaded: () => void;
  onError: (cause: unknown, fallbackKey: string) => void;
  onAccessLost: (loss: AccessLoss) => void;
}) {
  const { uiError } = useI18n();
  const [baseSnapshot, setSnapshot] = useState<WorkflowSnapshot | null>(null);
  const [schedule, setSchedule] = useState(closedSchedule);
  const [activity, setActivity] = useState<WorkflowActivity[]>([]);
  const [browsingDate, setBrowsingDate] = useState(adapter.preview ? previewDate : todayKey);
  const [todayDate, setTodayDate] = useState(adapter.preview ? previewDate : todayKey);
  const [snapshotDate, setSnapshotDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState('');
  const [reload, setReload] = useState(0);
  const dateResolved = useRef(!!adapter.preview);
  const accessLost = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const active = useRef(true);

  const date = view === 'Today' ? todayDate : browsingDate;
  const weekKey = appointmentWeekDates(browsingDate).join(',');
  const scheduleSnapshot = schedule.key === weekKey ? schedule.data : null;
  const snapshot =
    view === 'Schedule' && baseSnapshot && scheduleSnapshot ? scheduleSnapshot : baseSnapshot;

  const reportError = useEffectEvent(onError);
  const reportAccessLoss = useEffectEvent(onAccessLost);
  const scheduleErrorText = useEffectEvent((cause: unknown) =>
    uiError(cause, 'workflow.today.plannerLoadError'),
  );
  function removeRecords() {
    setSnapshot(null);
    setSchedule(closedSchedule);
    setActivity([]);
  }
  const receiveSnapshot = useEffectEvent((data: WorkflowSnapshot) => {
    // The snapshot is newer authority than /me and must still admit the open page.
    if (!permitsView(view, data.capabilities)) {
      accessLost.current = true;
      removeRecords();
      onAccessLost('page');
      onAccessDenied?.();
      return false;
    }
    setSnapshot(data);
    onLoaded();
    return true;
  });

  useEffect(() => {
    active.current = true;
    lifetime.current = new AbortController();
    return () => {
      active.current = false;
      lifetime.current?.abort();
    };
  }, [adapter]);

  useEffect(() => {
    if (accessLost.current) {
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
      .load(date, controller.signal, { q: search })
      .then((data) => {
        if (!current || !receiveSnapshot(data)) {
          return;
        }
        setSnapshotDate(date);
        if (!dateResolved.current) {
          dateResolved.current = true;
          const locationDate = practiceDateKey(new Date(), data.timeZone);
          setTodayDate(locationDate);
          if (locationDate !== date) {
            setBrowsingDate(locationDate);
          }
        }
      })
      .catch((cause) => {
        if (!current) {
          return;
        }
        reportError(cause, 'workflow.text.unableToOpenTheWorkflow');
        if (isAccessError(cause)) {
          removeRecords();
          reportAccessLoss('records');
          onAccessDenied?.();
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
  }, [adapter, date, reload, onAccessDenied, search]);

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

  const canReadSchedule = baseSnapshot?.capabilities?.appointmentsRead;
  useEffect(() => {
    if (view !== 'Schedule' || !canReadSchedule || accessLost.current) {
      return;
    }
    const controller = new AbortController();
    const key = weekKey;
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        setSchedule({ key, data: null, error: '', loading: true });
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
        setSchedule({ key, data, error: '', loading: false });
      })
      .catch((cause) => {
        if (controller.signal.aborted) {
          return;
        }
        if (isAccessError(cause)) {
          accessLost.current = true;
          removeRecords();
          setSchedule({ key, data: null, error: '', loading: false });
          reportAccessLoss('schedule');
          onAccessDenied?.();
        } else {
          setSchedule({ key, data: null, error: scheduleErrorText(cause), loading: false });
        }
      });
    return () => controller.abort();
  }, [adapter, weekKey, reload, view, canReadSchedule, onAccessDenied]);

  const activityPatientId = showActivity && snapshot?.capabilities?.activityRead ? patientId : null;
  useEffect(() => {
    if (!activityPatientId) {
      return;
    }
    const controller = new AbortController();
    adapter
      .detail<WorkflowActivity[] | { items: WorkflowActivity[] }>(
        `activity?patientId=${encodeURIComponent(activityPatientId)}`,
        controller.signal,
      )
      .then((data) => setActivity(Array.isArray(data) ? data : (data.items ?? [])))
      .catch((cause) => {
        if (!controller.signal.aborted) {
          reportError(cause, 'workflow.text.unableToLoadActivity');
        }
      });
    return () => {
      controller.abort();
      setActivity([]);
    };
  }, [adapter, activityPatientId]);

  const snapshotTime = snapshot?.asOf;
  useEffect(() => {
    if (view !== 'Patients' || !patientId || !snapshotTime) {
      return;
    }
    const controller = new AbortController();
    adapter
      .detail<PatientDetail>(`patients/${patientId}`, controller.signal)
      .then((detail) => {
        if (!controller.signal.aborted) {
          setSnapshot((current) => current && addPatientDetail(current, detail));
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          reportError(cause, 'workflow.text.thePatientProfileCouldNotBeOpened');
        }
      });
    return () => controller.abort();
  }, [adapter, patientId, view, snapshotTime]);

  function updateOpenSnapshot(update: (current: WorkflowSnapshot) => WorkflowSnapshot) {
    if (view === 'Schedule') {
      setSchedule((current) =>
        current.key === weekKey && current.data
          ? { ...current, data: update(current.data) }
          : current,
      );
    } else {
      setSnapshot((current) => current && update(current));
    }
  }
  async function loadPage(
    busyKey: string,
    resource: string,
    fallbackKey: string,
    add: (
      current: WorkflowSnapshot,
      page: Awaited<ReturnType<typeof adapter.page<WorkflowRecord>>>,
    ) => WorkflowSnapshot,
  ) {
    setLoadingMore(busyKey);
    try {
      const page = await adapter.page<WorkflowRecord>(resource, lifetime.current?.signal);
      if (active.current) {
        updateOpenSnapshot((current) => add(current, page));
      }
    } catch (cause) {
      if (active.current) {
        onError(cause, fallbackKey);
      }
    } finally {
      if (active.current) {
        setLoadingMore('');
      }
    }
  }
  async function loadMore(collection: string) {
    const cursor = snapshot?.pagination?.[collection]?.nextCursor;
    if (cursor && !loadingMore) {
      await loadPage(
        collection,
        `${pageResources[collection] ?? collection}?cursor=${encodeURIComponent(cursor)}&date=${date}&q=${encodeURIComponent(search)}`,
        'workflow.text.unableToLoadMoreRecords',
        (current, page) => addPage(current, collection, page),
      );
    }
  }
  async function loadHistory(kind: HistoryKind, id: string) {
    const cursor = snapshot?.relatedPagination?.[kind]?.[id]?.nextCursor;
    if (cursor && !loadingMore) {
      await loadPage(
        id,
        `${kind === 'documentVersions' ? 'documents' : 'templates'}/${id}/versions?cursor=${encodeURIComponent(cursor)}&limit=20`,
        'workflow.text.unableToLoadVersionHistory',
        (current, page) => addVersions(current, kind, id, page),
      );
    }
  }

  return {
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
    putDocument: (document: WorkflowDocument) =>
      updateOpenSnapshot((current) => replaceDocument(current, document)),
    refresh: () => setReload((count) => count + 1),
    retry() {
      accessLost.current = false;
      setReload((count) => count + 1);
    },
    /** Remove everything after the person opens a page their permissions do not include. */
    refuse() {
      accessLost.current = true;
      removeRecords();
      onAccessLost('page');
      onAccessDenied?.();
    },
    prepareView(next: WorkspaceView) {
      if (next === 'Today' && !adapter.preview && snapshot?.timeZone) {
        setTodayDate(practiceDateKey(new Date(), snapshot.timeZone));
      }
      if (next !== 'Schedule') {
        setSchedule(closedSchedule);
      }
    },
    /** For requests tied to this location: their abort signal, and whether it is still open. */
    signal: () => lifetime.current?.signal,
    isActive: () => active.current,
  };
}
