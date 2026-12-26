'use client';

import { useI18n } from '@/i18n/provider';
import { useRecordLabels } from '../use-record-labels';
import { docVersion } from '../workspace-model';
import {
  DocumentTypeField,
  Field,
  type FormSectionProps,
  PatientField,
  toggleId,
} from './FormField';

export function UploadFields({
  file,
  onFile,
  ...form
}: FormSectionProps & { file: File | null; onFile: (file: File | null) => void }) {
  const { t, formatNumber } = useI18n();
  const { modal } = form;
  return (
    <>
      <PatientField {...form} />
      <DocumentTypeField {...form} />
      <label className="wf-field">
        {t('workflow.text.file')}
        <input
          aria-label={t('workflow.text.fileLabel')}
          type="file"
          accept="application/pdf,image/jpeg,image/png"
          required
          onChange={(e) => onFile(e.target.files?.[0] ?? null)}
        />
        <small>
          {file
            ? t('workflow.document.fileSize', {
                name: file.name,
                size: formatNumber(Math.round(file.size / 1024)),
              })
            : t('workflow.text.chooseAPDFJPEGOrPNG')}
        </small>
      </label>
      {modal.document && (
        <div className="wf-notice">
          {t('workflow.document.replacementDescription', {
            title: modal.document.title ?? t('workflow.text.document'),
          })}
        </div>
      )}
    </>
  );
}

export function ReviewFields({ modal, snapshot, values, set }: FormSectionProps) {
  const { t, formatNumber } = useI18n();
  const { dateTime } = useRecordLabels();
  const zone = snapshot.timeZone;
  const input = { values, set };
  const version = modal.document ? docVersion(modal.document, modal.versionId) : undefined;
  return (
    <>
      <div className="wf-notice">
        {t('workflow.document.version', {
          version: formatNumber(version?.versionNumber ?? 1),
        })}{' '}
        ·{' '}
        {modal.document &&
          (version?.originalFilename ?? version?.fileName ?? t('workflow.text.document'))}
      </div>
      <Field name="decision" label={t('workflow.text.reviewDecision')} {...input} required>
        <option value="accepted">{t('workflow.text.acceptThisVersion')}</option>
        <option value="replacement_required">
          {t('workflow.text.rejectAndRequestReplacement')}
        </option>
      </Field>
      <div className="wf-field">
        <span>{t('workflow.text.applyThisReviewToVisitRequirements')}</span>
        {snapshot.appointments
          .filter(
            (a) =>
              a.patientId === modal.document?.patientId &&
              !['cancelled', 'completed', 'no_show'].includes(a.status),
          )
          .flatMap((a) =>
            (a.requirements ?? [])
              .filter(
                (r) =>
                  r.documentTypeId === modal.document?.documentTypeId &&
                  r.lifecycleState !== 'waived',
              )
              .map((req) => (
                <label className="wf-checkbox" key={req.id}>
                  <input
                    type="checkbox"
                    checked={(values.requirementIds ?? '').split(',').includes(req.id)}
                    onChange={(e) =>
                      set(
                        'requirementIds',
                        toggleId(values.requirementIds ?? '', req.id, e.target.checked),
                      )
                    }
                  />
                  {req.labelSnapshot ?? req.label} · {dateTime(a.scheduledAt, zone, true)}
                </label>
              )),
          )}
        <small>{t('workflow.text.evidenceReuseRulesAreCheckedForEachSelectedVisit')}</small>
      </div>
      <Field
        name="reason"
        label={t('workflow.text.reviewNote')}
        type="textarea"
        {...input}
        required={values.decision === 'replacement_required' || !!version?.review}
      />
    </>
  );
}

export function EvidenceFields({ modal, snapshot, values, set }: FormSectionProps) {
  const { t, formatNumber } = useI18n();
  const input = { values, set };
  return (
    <Field
      name="documentVersionId"
      label={t('workflow.text.eligibleDocumentVersion')}
      {...input}
      required
    >
      <option value="">{t('workflow.text.chooseAnEligibleDocument')}</option>
      {snapshot.documents
        .filter(
          (d) =>
            !d.archivedAt &&
            d.documentTypeId === modal.requirement?.documentTypeId &&
            d.patientId === modal.patientId &&
            d.currentVersion?.status === 'available' &&
            (modal.requirement?.reviewRequired === false ||
              d.currentVersion?.review?.decision === 'accepted'),
        )
        .map((d) => (
          <option key={d.id} value={d.currentVersion!.id}>
            {t('workflow.document.optionVersion', {
              title: d.title ?? t('workflow.text.document'),
              version: formatNumber(d.currentVersion!.versionNumber ?? 1),
            })}
          </option>
        ))}
    </Field>
  );
}
