'use client';

import { useI18n } from '@/i18n/provider';
import type { OpenModal } from '../workspace-model';
import { Field, type FormInput } from './FormField';

const reasons: Partial<Record<OpenModal['kind'], [value: string, labelKey: string][]>> = {
  waiver: [
    ['not_applicable', 'workflow.text.notApplicableToThisVisit'],
    ['clinician_directed', 'workflow.text.clinicianDirectedException'],
    ['patient_declined', 'workflow.text.patientDeclined'],
  ],
  revoke: [
    ['entered_in_error', 'workflow.text.waiverEnteredInError'],
    ['policy_change', 'workflow.text.requirementsChanged'],
    ['new_evidence_needed', 'workflow.text.newEvidenceIsNeeded'],
  ],
  archive: [
    ['duplicate', 'workflow.text.duplicateDocument'],
    ['superseded', 'workflow.text.supersededDocument'],
    ['entered_in_error', 'workflow.text.addedInError'],
  ],
  restore: [
    ['archived_in_error', 'workflow.text.archivedInError'],
    ['needed_for_care', 'workflow.text.neededForCurrentCare'],
  ],
  'request-cancel': [
    ['no_longer_needed', 'workflow.text.noLongerNeeded'],
    ['entered_in_error', 'workflow.text.createdInError'],
    ['patient_requested', 'workflow.text.patientRequested'],
  ],
};

/** The recorded reason for archiving, restoring, waiving, revoking or cancelling a request. */
export function ReasonFields({ kind, ...input }: FormInput & { kind: OpenModal['kind'] }) {
  const { t } = useI18n();
  const choices = reasons[kind];
  return choices ? (
    <Field name="reason" label={t('workflow.text.reason')} {...input} required>
      <option value="">{t('workflow.text.chooseAReason')}</option>
      {choices.map(([value, labelKey]) => (
        <option key={value} value={value}>
          {t(labelKey)}
        </option>
      ))}
    </Field>
  ) : null;
}

export function CancellationFields(input: FormInput) {
  const { t } = useI18n();
  return (
    <>
      <Field name="reasonCode" label={t('workflow.text.cancellationReason')} {...input} required>
        <option value="patient_requested">{t('workflow.text.patientRequested')}</option>
        <option value="provider_unavailable">{t('workflow.text.providerUnavailable')}</option>
        <option value="scheduling_error">{t('workflow.text.schedulingError')}</option>
        <option value="other">{t('workflow.text.other')}</option>
      </Field>
      <Field
        name="reason"
        label={t('workflow.text.additionalDetails')}
        type="textarea"
        {...input}
        required
      />
    </>
  );
}

export function ChecklistConfirmation({ values, set }: FormInput) {
  const { t } = useI18n();
  return (
    <label className="wf-checkbox">
      <input
        type="checkbox"
        required
        checked={values.apply === 'yes'}
        onChange={(e) => set('apply', e.target.checked ? 'yes' : '')}
      />
      {t('workflow.text.replaceThisVisitSChecklistWithTheCurrentPublishedRules')}
    </label>
  );
}
