'use client';

import { useI18n } from '@/i18n/provider';
import type { Requirement, WorkflowAppointment, WorkflowPatient } from '@/lib/api/workflow';
import { RequirementRow } from './RequirementRow';
import { ReadinessStrip } from './WorkspaceParts';
import { useRecordLabels } from './use-record-labels';
import type { OpenModal, PermissionCheck } from './workspace-model';

const nextStatuses: Record<string, string[]> = {
  scheduled: ['confirmed', 'checked_in', 'no_show'],
  confirmed: ['checked_in', 'no_show'],
  checked_in: ['in_progress'],
  in_progress: ['completed'],
};

export function VisitDetails({
  appointment,
  patients,
  zone,
  inSchedule,
  busy,
  can,
  onClose,
  onOpenRequirement,
  onOpenPatient,
  onOpenModal,
  onStatusChange,
}: {
  appointment: WorkflowAppointment;
  patients: WorkflowPatient[];
  zone: string;
  inSchedule: boolean;
  busy: boolean;
  can: PermissionCheck;
  onClose: () => void;
  onOpenRequirement: (appointment: WorkflowAppointment, requirement: Requirement) => void;
  onOpenPatient: (patientId: string) => void;
  onOpenModal: (modal: OpenModal) => void;
  onStatusChange: (appointment: WorkflowAppointment, status: string) => void;
}) {
  const { t } = useI18n();
  const { pretty, dateTime, patientName } = useRecordLabels();
  return (
    <>
      <div className="wf-section-head">
        <h2>{t('workflow.text.visitDetails')}</h2>
        <button
          aria-label={t('workflow.text.closeAppointmentDetails')}
          className="wf-link"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <h3>
        {patientName(patients.find((p) => p.id === appointment.patientId) ?? appointment.patient)}
      </h3>
      <p>{dateTime(appointment.scheduledAt, zone, true)}</p>
      <ReadinessStrip appointment={appointment} />
      {appointment.requirements?.map((req) => (
        <RequirementRow
          key={req.id}
          requirement={req}
          label={req.labelSnapshot ?? req.label ?? req.name}
          status={pretty(req.progressState ?? req.state ?? req.status)}
          busy={busy}
          can={can}
          onOpenActions={() => onOpenRequirement(appointment, req)}
        />
      ))}
      <div className="wf-actions wf-detail-actions">
        {can('requirementsManage') && (
          <button
            className="wf-button"
            onClick={() => onOpenModal({ kind: 'reconcile', appointment })}
          >
            {t('workflow.text.updateChecklist')}
          </button>
        )}
        <button className="wf-button" onClick={() => onOpenPatient(appointment.patientId)}>
          {t('workflow.text.viewPatient')}
        </button>
        {can('appointment.update', appointment) &&
          !['cancelled', 'completed', 'no_show'].includes(appointment.status) && (
            <>
              <button
                className="wf-button"
                onClick={() => onOpenModal({ kind: 'booking', appointment })}
              >
                {t(inSchedule ? 'workflow.today.reschedule' : 'workflow.text.editAppointment')}
              </button>
              <label className="wf-field">
                {t('workflow.text.visitStatus')}
                <select
                  value={appointment.status}
                  disabled={busy}
                  onChange={(e) => onStatusChange(appointment, e.target.value)}
                >
                  {Array.from(
                    new Set([appointment.status, ...(nextStatuses[appointment.status] ?? [])]),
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
                  onClick={() => onOpenModal({ kind: 'cancel', appointment })}
                >
                  {t('workflow.text.cancelAppointment')}
                </button>
              )}
            </>
          )}
      </div>
    </>
  );
}
