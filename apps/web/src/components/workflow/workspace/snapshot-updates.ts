import {
  normalizeSnapshot,
  type WorkflowAppointment,
  type WorkflowDocument,
  type WorkflowPagination,
  type WorkflowPatient,
  type WorkflowRecord,
  type WorkflowRequest,
  type WorkflowSnapshot,
} from '@/lib/api/workflow';

export type HistoryKind = 'documentVersions' | 'templateVersions';
type Page = { data: WorkflowRecord[]; pagination: WorkflowPagination };
export type PatientDetail = WorkflowPatient & {
  appointments?: WorkflowAppointment[];
  documents?: WorkflowDocument[];
  requests?: WorkflowRequest[];
};

/** Keep known records and add the ones this page brings, without repeating any. */
const withNew = <T extends { id: string }>(known: T[] = [], incoming: T[]) => [
  ...known,
  ...incoming.filter((item) => !known.some((previous) => previous.id === item.id)),
];

/** Newer copies replace the ones already loaded. */
const withLatest = <T extends { id: string }>(known: T[], incoming: T[] = []) => [
  ...known.filter((item) => !incoming.some((next) => next.id === item.id)),
  ...incoming,
];

export function addPage(snapshot: WorkflowSnapshot, collection: string, page: Page) {
  const known = (snapshot as unknown as Record<string, WorkflowRecord[] | undefined>)[collection];
  return normalizeSnapshot({
    ...snapshot,
    [collection]: withNew(known, page.data),
    pagination: { ...snapshot.pagination, [collection]: page.pagination },
  } as WorkflowSnapshot);
}

export function addVersions(
  snapshot: WorkflowSnapshot,
  kind: HistoryKind,
  recordId: string,
  page: Page,
) {
  const collection = kind === 'documentVersions' ? 'documents' : 'templates';
  return normalizeSnapshot({
    ...snapshot,
    [collection]: snapshot[collection].map((record) =>
      record.id === recordId
        ? { ...record, versions: withNew<WorkflowRecord>(record.versions, page.data) }
        : record,
    ),
    relatedPagination: {
      ...snapshot.relatedPagination,
      [kind]: { ...snapshot.relatedPagination?.[kind], [recordId]: page.pagination },
    },
  } as WorkflowSnapshot);
}

export function addPatientDetail(snapshot: WorkflowSnapshot, detail: PatientDetail) {
  return normalizeSnapshot({
    ...snapshot,
    patients: withLatest(snapshot.patients, [detail]),
    appointments: withLatest(snapshot.appointments, detail.appointments),
    documents: withLatest(snapshot.documents, detail.documents),
    requests: withLatest(
      snapshot.requests,
      detail.requests?.map((request) => ({
        ...request,
        status: request.status ?? request.state ?? 'open',
      })),
    ),
  });
}

export const replaceDocument = (snapshot: WorkflowSnapshot, document: WorkflowDocument) =>
  normalizeSnapshot({ ...snapshot, documents: withLatest(snapshot.documents, [document]) });
