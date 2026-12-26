'use client';

import { useI18n } from '@/i18n/provider';
import { Field, type FormInput } from './FormField';

export function PatientFields(input: FormInput) {
  const { t } = useI18n();
  return (
    <div className="wf-form-grid">
      <Field name="firstName" label={t('workflow.text.firstName')} {...input} required />
      <Field name="lastName" label={t('workflow.text.lastName')} {...input} required />
      <Field name="email" label={t('workflow.text.email')} type="email" {...input} />
      <Field name="phone" label={t('workflow.text.phone')} type="tel" {...input} />
      <Field name="dateOfBirth" label={t('workflow.text.dateOfBirth')} type="date" {...input} />
    </div>
  );
}
