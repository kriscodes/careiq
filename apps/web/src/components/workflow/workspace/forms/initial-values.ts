import type { TemplateField, TemplateVersion, WorkflowSnapshot } from '@/lib/api/workflow';
import { type FormValues, localInput, type OpenModal } from '../workspace-model';

/** Preparation uses the published version; editing starts from the newest one. */
export const sourceTemplateVersion = ({ kind, template }: OpenModal) =>
  kind === 'prepare'
    ? template?.versions?.find((version) => version.id === template.publishedVersionId)
    : template?.versions?.at(-1);

export const templateFields = (version?: TemplateVersion): TemplateField[] =>
  version?.fields ?? version?.fieldSchema ?? [];

export function initialValues(
  modal: OpenModal,
  snapshot: WorkflowSnapshot,
  date: string,
): FormValues {
  const { appointment, document, patient, requirement, template } = modal;
  const zone = snapshot.timeZone;
  const [firstVisitType] = snapshot.visitTypes;
  const start = appointment?.scheduledAt ?? modal.initialScheduledAt;
  const bookedMinutes =
    appointment?.endsAt &&
    Math.round((Date.parse(appointment.endsAt) - Date.parse(appointment.scheduledAt)) / 60000);
  return {
    firstName: patient?.firstName ?? '',
    lastName: patient?.lastName ?? '',
    email: patient?.email ?? '',
    phone: patient?.phone ?? '',
    dateOfBirth: patient?.dateOfBirth?.slice(0, 10) ?? '',
    patientId: modal.patientId ?? appointment?.patientId ?? '',
    providerId:
      appointment?.providerId ?? modal.initialProviderId ?? snapshot.providers[0]?.id ?? '',
    visitTypeId: appointment?.visitTypeId ?? firstVisitType?.id ?? '',
    scheduledAt: start ? localInput(start, zone) : `${date}T09:00`,
    durationMinutes: String(
      appointment?.durationMinutes ??
        modal.initialDurationMinutes ??
        (appointment?.endsAt ? bookedMinutes : (firstVisitType?.defaultDurationMinutes ?? 30)),
    ),
    reason: modal.kind === 'booking' ? (appointment?.reason ?? '') : '',
    reasonCode: 'patient_requested',
    documentTypeId:
      document?.documentTypeId ?? requirement?.documentTypeId ?? template?.documentTypeId ?? '',
    decision: 'accepted',
    purpose: 'collection',
    recipientEmail: snapshot.patients.find((p) => p.id === modal.patientId)?.email ?? '',
    dueAt: date,
    expiresAt: '',
    documentTypeIds: requirement?.id ?? '',
    title: template?.name ?? template?.title ?? '',
    content: sourceTemplateVersion(modal)?.content ?? '',
    appointmentId: appointment?.id ?? '',
    requirementIds:
      requirement?.id ??
      (appointment?.requirements ?? [])
        .filter(
          (r) => r.documentTypeId === document?.documentTypeId && r.lifecycleState !== 'waived',
        )
        .map((r) => r.id)
        .join(','),
  };
}
