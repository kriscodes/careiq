import { useI18n } from '@/i18n/provider';
import { patientName as recordPatientName } from '@/lib/api/workflow';
import { workflowDate, workflowStatus } from '../workflow-i18n';

/** Localized text for the record values that every workflow screen shows. */
export function useRecordLabels() {
  const { t, locale } = useI18n();
  return {
    pretty: (value?: string | null) => workflowStatus(locale, value),
    dateTime: (value: string | null | undefined, zone: string, date = false) =>
      workflowDate(locale, value, zone, date),
    patientName: (patient?: Parameters<typeof recordPatientName>[0]) =>
      patient ? recordPatientName(patient) : t('workflow.labels.patientUnavailable'),
  };
}
