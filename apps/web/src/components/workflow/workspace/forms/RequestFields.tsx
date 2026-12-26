'use client';

import { useI18n } from '@/i18n/provider';
import { useRecordLabels } from '../use-record-labels';
import { docVersion } from '../workspace-model';
import { Field, type FormSectionProps, PatientField, toggleId } from './FormField';

export function RequestFields(form: FormSectionProps) {
  const { t, formatNumber } = useI18n();
  const { dateTime } = useRecordLabels();
  const { snapshot, values, set } = form;
  const zone = snapshot.timeZone;
  const input = { values, set };
  return (
    <>
      <PatientField {...form} />
      <Field name="purpose" label={t('workflow.text.requestPurpose')} {...input}>
        <option value="collection">{t('workflow.text.collectDocuments')}</option>
        <option value="signature">{t('workflow.text.requestSignature')}</option>
      </Field>
      <Field
        name="recipientEmail"
        label={t('workflow.text.recipientEmail')}
        type="email"
        {...input}
        required
      />
      <Field name="appointmentId" label={t('workflow.text.relatedAppointment')} {...input}>
        <option value="">{t('workflow.text.noAppointment')}</option>
        {snapshot.appointments
          .filter(
            (a) =>
              a.patientId === values.patientId &&
              !['cancelled', 'completed', 'no_show'].includes(a.status),
          )
          .map((a) => (
            <option key={a.id} value={a.id}>
              {dateTime(a.scheduledAt, zone, true)} · {a.reason ?? t('workflow.text.appointment')}
            </option>
          ))}
      </Field>
      <div className="wf-field">
        <span>{t('workflow.text.visitRequirementsToRequest')}</span>
        {snapshot.appointments
          .filter(
            (a) =>
              a.patientId === values.patientId &&
              (!values.appointmentId || a.id === values.appointmentId) &&
              !['cancelled', 'completed', 'no_show'].includes(a.status),
          )
          .flatMap((a) =>
            (a.requirements ?? []).filter(
              (req) =>
                !['waived', 'retired', 'superseded'].includes(req.lifecycleState ?? '') &&
                req.progressState !== 'waived',
            ),
          )
          .map((req) => (
            <label className="wf-checkbox" key={req.id}>
              <input
                type="checkbox"
                checked={values.documentTypeIds.split(',').includes(req.id)}
                onChange={(e) =>
                  set('documentTypeIds', toggleId(values.documentTypeIds, req.id, e.target.checked))
                }
              />
              {req.labelSnapshot ?? req.label ?? t('workflow.text.requiredDocument')}
            </label>
          ))}
      </div>
      {values.purpose === 'signature' && (
        <Field
          name="sourceDocumentVersionId"
          label={t('workflow.text.documentToSign')}
          {...input}
          required
        >
          <option value="">{t('workflow.text.chooseASourceDocument')}</option>
          {snapshot.documents
            .filter(
              (d) =>
                d.patientId === values.patientId &&
                !d.archivedAt &&
                docVersion(d)?.status === 'available',
            )
            .map((d) => (
              <option key={d.id} value={docVersion(d)?.id}>
                {t('workflow.document.optionVersion', {
                  title: d.title ?? t('workflow.text.document'),
                  version: formatNumber(docVersion(d)?.versionNumber ?? 1),
                })}
              </option>
            ))}
        </Field>
      )}
      <div className="wf-form-grid">
        <Field name="dueAt" label={t('workflow.text.dueDate')} type="date" {...input} />
        <Field name="expiresAt" label={t('workflow.text.linkExpires')} type="date" {...input} />
      </div>
    </>
  );
}
