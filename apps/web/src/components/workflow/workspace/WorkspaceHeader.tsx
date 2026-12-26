'use client';

import { useI18n } from '@/i18n/provider';
import type { WorkspaceView } from '@/lib/api/practice';
import type { WorkflowPatient } from '@/lib/api/workflow';
import { communicationText } from '../communication-i18n';
import { useRecordLabels } from './use-record-labels';
import type { PermissionCheck } from './workspace-model';

const titleKeys: Partial<Record<WorkspaceView, string>> = {
  Manager: 'workflow.insurance.managerTitle',
  Insurance: 'workflow.insurance.queue',
  Today: 'workflow.navigation.today',
  Schedule: 'workflow.navigation.schedule',
  Patients: 'workflow.text.peopleFirstAlways',
  Documents: 'workflow.text.paperworkInItsPlace',
  Templates: 'workflow.text.aHeadStartOnTheDetails',
};
const subtitleKeys: Partial<Record<WorkspaceView, string>> = {
  Manager: 'workflow.insurance.managerSubtitle',
  Insurance: 'workflow.insurance.queueHint',
  Today: 'workflow.today.subtitle',
  Schedule: 'workflow.today.plannerSubtitle',
  Patients: 'workflow.text.theRightDetailsReadyWhenYouNeedThem',
  Documents: 'workflow.text.collectReviewAndKeepEveryVersionConnected',
  Templates: 'workflow.text.reusableFormsForAMoreFamiliarWelcome',
};

export function WorkspaceHeader({
  view,
  patient,
  can,
  onNewPatient,
  onBook,
}: {
  view: WorkspaceView;
  patient?: WorkflowPatient;
  can: PermissionCheck;
  onNewPatient: () => void;
  onBook: () => void;
}) {
  const { t, locale } = useI18n();
  const { patientName } = useRecordLabels();
  const titleKey = titleKeys[view];
  const subtitleKey = subtitleKeys[view];
  return (
    <div className="wf-page-head">
      <div>
        <p className="wf-eyebrow">
          {view === 'Manager' || view === 'Insurance'
            ? t(`workflow.navigation.${view.toLowerCase()}`)
            : t('workflow.text.yourFRONTDESKINFOCUS')}
        </p>
        <h1>
          {view === 'Patients' && patient
            ? patientName(patient)
            : titleKey
              ? t(titleKey)
              : communicationText(locale, view.toLowerCase())}
        </h1>
        <p>
          {subtitleKey ? t(subtitleKey) : communicationText(locale, `${view.toLowerCase()}Hint`)}
        </p>
      </div>
      <div className="wf-actions">
        {can('patient.create') && (
          <button className="wf-button" onClick={onNewPatient}>
            {t('workflow.text.newPatient')}
          </button>
        )}
        {can('appointment.create') && (
          <button className="wf-button wf-primary" onClick={onBook}>
            {t('workflow.text.bookAppointment')}
          </button>
        )}
      </div>
    </div>
  );
}
