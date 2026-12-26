import type { WorkspaceView } from '@/lib/api/practice';
import type {
  Requirement,
  WorkflowAppointment,
  WorkflowDocument,
  WorkflowPatient,
  WorkflowRecord,
  WorkflowRequest,
  WorkflowSnapshot,
  WorkflowTemplate,
} from '@/lib/api/workflow';

export type OpenModal = {
  initialScheduledAt?: string;
  initialProviderId?: string;
  initialDurationMinutes?: number;
  kind:
    | 'patient'
    | 'booking'
    | 'upload'
    | 'review'
    | 'archive'
    | 'restore'
    | 'cancel'
    | 'request'
    | 'template'
    | 'prepare'
    | 'waiver'
    | 'revoke'
    | 'request-cancel'
    | 'reconcile'
    | 'evidence';
  patientId?: string;
  appointment?: WorkflowAppointment;
  document?: WorkflowDocument;
  patient?: WorkflowPatient;
  template?: WorkflowTemplate;
  request?: WorkflowRequest;
  requirement?: Requirement;
  versionId?: string;
};

export function permitsView(
  view: WorkspaceView,
  capabilities: WorkflowSnapshot['capabilities'],
): boolean {
  switch (view) {
    case 'Today':
    case 'Schedule':
    case 'Notifications':
      return capabilities?.appointmentsRead === true;
    case 'Patients':
      return capabilities?.patientsRead === true;
    case 'Documents':
      return capabilities?.documentsRead === true;
    case 'Templates':
      return capabilities?.documentsRead === true || capabilities?.configurationManage === true;
    case 'Communications':
      return capabilities?.patientsRead === true && capabilities?.documentsRead === true;
    case 'Insurance':
      return capabilities?.patientsRead === true && capabilities?.appointmentsRead === true;
    case 'Manager':
      return (
        capabilities?.workManage === true &&
        capabilities?.patientsRead === true &&
        capabilities?.appointmentsRead === true
      );
  }
}

export type FormValues = Record<string, string>;

export const docVersion = (document: WorkflowDocument, versionId?: string) =>
  versionId
    ? [document.currentVersion, document.candidateVersion, ...(document.versions ?? [])].find(
        (version) => version?.id === versionId,
      )
    : (document.candidateVersion ?? document.currentVersion ?? document.versions?.at(-1));

export const documentState = (document: WorkflowDocument) =>
  document.archivedAt
    ? 'archived'
    : (docVersion(document)?.review?.decision ??
      document.reviewStatus ??
      docVersion(document)?.status ??
      'processing');

export function localInput(value: string, zone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(value));
  const get = (key: string) => parts.find((p) => p.type === key)?.value;
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

export type PermissionCheck = (action: string, record?: WorkflowRecord) => boolean;

export type RequirementContext = { appointment: WorkflowAppointment; requirement: Requirement };

/** Find the document linked to a requirement, and the exact version staff should act on. */
export function requirementDocument(
  context: RequirementContext,
  snapshotDocuments: WorkflowDocument[],
  preview = false,
) {
  const req = context.requirement;
  const evidence = req.progressState === 'satisfied' ? req.selectedEvidence : null;
  const versionId =
    evidence?.documentVersionId ??
    req.candidateVersionId ??
    req.evidenceVersionId ??
    req.documentVersionId;
  const id = evidence?.documentId ?? (evidence ? undefined : req.candidateDocumentId);
  const documents = snapshotDocuments.filter(
    (doc) =>
      doc.patientId === context.appointment.patientId && doc.documentTypeId === req.documentTypeId,
  );
  const document = id
    ? documents.find((doc) => doc.id === id)
    : versionId
      ? documents.find((doc) => docVersion(doc, versionId))
      : preview && documents.length === 1
        ? documents[0]
        : undefined;
  return {
    document,
    documentId: id ?? document?.id,
    versionId: versionId ?? (preview && document ? docVersion(document)?.id : undefined),
  };
}

export const hasRequirementActions = (can: PermissionCheck, requirement: Requirement) =>
  can('documentsRead') ||
  can('document.upload') ||
  can('request.send') ||
  can('requirement.waive', requirement) ||
  can('document.review');
