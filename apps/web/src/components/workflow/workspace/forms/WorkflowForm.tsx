'use client';

import { type FormEvent, useRef, useState } from 'react';
import { AccessLoading } from '@/components/access/AccessLoading';
import { localizeNotice } from '@/i18n/notice';
import { useI18n } from '@/i18n/provider';
import type { WorkflowAdapter, WorkflowSnapshot } from '@/lib/api/workflow';
import { Modal } from '../../../Modal';
import { WorkflowInputError } from '../../workflow-i18n';
import type { FormValues, OpenModal } from '../workspace-model';
import { BookingFields } from './BookingFields';
import { EvidenceFields, ReviewFields, UploadFields } from './DocumentFields';
import { PatientFields } from './PatientFields';
import { CancellationFields, ChecklistConfirmation, ReasonFields } from './ReasonFields';
import { RequestFields } from './RequestFields';
import { PreparationFields, TemplateFields } from './TemplateFields';
import { formTextKeys } from './form-text';
import { initialValues, sourceTemplateVersion, templateFields } from './initial-values';

/** The dialog behind every staff form. It keeps the answers when a save fails. */
export function WorkflowForm({
  modal,
  snapshot,
  date,
  onSubmit,
  onBusyChange,
  onClose,
  adapter,
}: {
  modal: OpenModal;
  snapshot: WorkflowSnapshot;
  date: string;
  onSubmit: (values: FormValues, file: File | null, key: string) => Promise<void>;
  onBusyChange: (value: boolean) => void;
  onClose: () => void;
  adapter: WorkflowAdapter;
}) {
  const { t, uiError } = useI18n();
  const { kind } = modal;
  const text = formTextKeys(modal);
  const [values, setValues] = useState(() => initialValues(modal, snapshot, date));
  const [fields, setFields] = useState(() => templateFields(sourceTemplateVersion(modal)));
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const attempt = useRef({ fingerprint: '', key: crypto.randomUUID() });
  const set = (name: string, value: string) =>
    setValues((current) => ({
      ...current,
      [name]: value,
      ...(name === 'patientId'
        ? { recipientEmail: snapshot.patients.find((p) => p.id === value)?.email ?? '' }
        : {}),
    }));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setBusy(true);
    onBusyChange(true);
    setError('');
    const submittedValues = {
      ...values,
      ...(kind === 'template' ? { templateFields: JSON.stringify(fields) } : {}),
    };
    // Retrying unchanged answers reuses the key, so the server cannot save them twice.
    const fingerprint = JSON.stringify({
      values: submittedValues,
      file: file ? [file.name, file.size, file.lastModified] : null,
    });
    if (attempt.current.fingerprint !== fingerprint) {
      attempt.current = { fingerprint, key: crypto.randomUUID() };
    }
    try {
      await onSubmit(submittedValues, file, attempt.current.key);
    } catch (cause) {
      setError(
        cause instanceof WorkflowInputError
          ? cause.message
          : uiError(cause, 'workflow.text.theChangeCouldNotBeSavedYourEntriesAreStillHere'),
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }
  const form = { modal, snapshot, values, set };
  return (
    <Modal
      className={kind === 'booking' ? 'wf-booking-dialog' : undefined}
      title={t(text.title)}
      description={t(text.description)}
      onClose={onClose}
      busy={busy}
    >
      <form className={`wf-form${kind === 'booking' ? ' wf-booking-form' : ''}`} onSubmit={submit}>
        {error && (
          <div className="wf-notice wf-error" role="alert">
            {localizeNotice(t, error)}
          </div>
        )}
        <fieldset disabled={busy}>
          {kind === 'patient' && <PatientFields values={values} set={set} />}
          {kind === 'booking' && <BookingFields {...form} adapter={adapter} onError={setError} />}
          {kind === 'upload' && <UploadFields {...form} file={file} onFile={setFile} />}
          {kind === 'review' && <ReviewFields {...form} />}
          {kind === 'evidence' && <EvidenceFields {...form} />}
          {kind === 'request' && <RequestFields {...form} />}
          {kind === 'template' && <TemplateFields {...form} fields={fields} onFields={setFields} />}
          {kind === 'prepare' && <PreparationFields {...form} fields={fields} />}
          {kind === 'cancel' && <CancellationFields values={values} set={set} />}
          {kind === 'reconcile' && <ChecklistConfirmation values={values} set={set} />}
          <ReasonFields kind={kind} values={values} set={set} />
        </fieldset>
        <footer className="wf-dialog-footer">
          <button type="button" className="wf-button" onClick={onClose} disabled={busy}>
            {t('workflow.text.cancel')}
          </button>
          <button
            type="submit"
            className={`wf-button ${['cancel', 'archive', 'request-cancel'].includes(kind) ? 'wf-destructive' : 'wf-primary'}`}
            disabled={busy}
          >
            {busy ? <AccessLoading label={t('workflow.text.saving')} inline /> : t(text.submit)}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
