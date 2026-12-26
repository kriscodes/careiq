'use client';

import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import type { WorkflowSnapshot } from '@/lib/api/workflow';
import { useRecordLabels } from '../use-record-labels';
import type { FormValues, OpenModal } from '../workspace-model';

/** The current answers, and how to change one. */
export type FormInput = {
  values: FormValues;
  set: (name: string, value: string) => void;
};
export type FormSectionProps = FormInput & { modal: OpenModal; snapshot: WorkflowSnapshot };

type FieldProps = FormInput & {
  name: string;
  label: string;
  type?: string;
  required?: boolean;
  children?: ReactNode;
  hint?: string;
};

export function Field({
  name,
  label,
  values,
  set,
  type = 'text',
  required = false,
  children,
  hint,
}: FieldProps) {
  return (
    <label className="wf-field">
      <span>
        {label}
        {required ? ' *' : ''}
      </span>
      {children ? (
        <select
          aria-label={label}
          required={required}
          name={name}
          value={values[name] ?? ''}
          onChange={(e) => set(name, e.target.value)}
        >
          {children}
        </select>
      ) : type === 'textarea' ? (
        <textarea
          aria-label={label}
          name={name}
          value={values[name] ?? ''}
          onChange={(e) => set(name, e.target.value)}
          required={required}
        />
      ) : (
        <input
          aria-label={label}
          name={name}
          type={type}
          value={values[name] ?? ''}
          onChange={(e) => set(name, e.target.value)}
          required={required}
          maxLength={type === 'text' ? 300 : undefined}
        />
      )}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function PatientField({ modal, snapshot, values, set }: FormSectionProps) {
  const { t } = useI18n();
  const { patientName } = useRecordLabels();
  const { appointment } = modal;
  return (
    <Field name="patientId" label={t('workflow.text.patient')} values={values} set={set} required>
      <option value="">{t('workflow.text.chooseAPatient')}</option>
      {appointment &&
        !snapshot.patients.some((patient) => patient.id === appointment.patientId) && (
          <option value={appointment.patientId}>{patientName(appointment.patient)}</option>
        )}
      {snapshot.patients.map((p) => (
        <option value={p.id} key={p.id}>
          {patientName(p)}
        </option>
      ))}
    </Field>
  );
}

export function DocumentTypeField({ snapshot, values, set }: FormSectionProps) {
  const { t } = useI18n();
  return (
    <Field
      name="documentTypeId"
      label={t('workflow.text.documentType')}
      values={values}
      set={set}
      required
    >
      <option value="">{t('workflow.text.chooseADocumentType')}</option>
      {snapshot.documentTypes.map((d) => (
        <option key={d.id} value={d.id}>
          {d.name}
        </option>
      ))}
    </Field>
  );
}

/** Checkboxes whose selected ids are stored together as one comma-separated answer. */
export function toggleId(selected: string, id: string, checked: boolean) {
  const ids = selected.split(',').filter(Boolean);
  return (checked ? [...ids, id] : ids.filter((other) => other !== id)).join(',');
}
