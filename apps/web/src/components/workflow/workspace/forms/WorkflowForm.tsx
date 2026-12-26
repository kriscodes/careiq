'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/Icon';
import { AccessLoading } from '@/components/access/AccessLoading';
import { localizeNotice } from '@/i18n/notice';
import { useI18n } from '@/i18n/provider';
import {
  type TemplateField,
  type WorkflowAdapter,
  type WorkflowSnapshot,
  loadWorkflowAvailability,
  patientName as recordPatientName,
} from '@/lib/api/workflow';
import { Modal } from '../../../Modal';
import { WorkflowInputError, workflowDate } from '../../workflow-i18n';
import { type OpenModal, type Values, docVersion, localInput } from '../workspace-model';
import { Field } from './FormField';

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
  onSubmit: (values: Values, file: File | null, key: string) => Promise<void>;
  onBusyChange: (value: boolean) => void;
  onClose: () => void;
  adapter: WorkflowAdapter;
}) {
  const { t, locale, formatNumber, uiError } = useI18n();
  const dateTime = (value: string | null | undefined, zone: string, date = false) =>
    workflowDate(locale, value, zone, date);
  const patientName = (patient?: Parameters<typeof recordPatientName>[0]) =>
    patient ? recordPatientName(patient) : t('workflow.labels.patientUnavailable');
  const m = modal;
  const zone = snapshot.timeZone;
  const latestTemplate =
    m.kind === 'prepare'
      ? m.template?.versions?.find((v) => v.id === m.template?.publishedVersionId)
      : m.template?.versions?.at(-1);
  const [values, setValues] = useState<Values>(() => ({
    firstName: m.patient?.firstName ?? '',
    lastName: m.patient?.lastName ?? '',
    email: m.patient?.email ?? '',
    phone: m.patient?.phone ?? '',
    dateOfBirth: m.patient?.dateOfBirth?.slice(0, 10) ?? '',
    patientId: m.patientId ?? m.appointment?.patientId ?? '',
    providerId: m.appointment?.providerId ?? m.initialProviderId ?? snapshot.providers[0]?.id ?? '',
    visitTypeId: m.appointment?.visitTypeId ?? snapshot.visitTypes[0]?.id ?? '',
    scheduledAt: m.appointment
      ? localInput(m.appointment.scheduledAt, zone)
      : m.initialScheduledAt
        ? localInput(m.initialScheduledAt, zone)
        : `${date}T09:00`,
    durationMinutes: String(
      m.appointment?.durationMinutes ??
        m.initialDurationMinutes ??
        (m.appointment?.endsAt
          ? Math.round(
              (Date.parse(m.appointment.endsAt) - Date.parse(m.appointment.scheduledAt)) / 60000,
            )
          : (snapshot.visitTypes[0]?.defaultDurationMinutes ?? 30)),
    ),
    reason: m.kind === 'booking' ? (m.appointment?.reason ?? '') : '',
    reasonCode: 'patient_requested',
    documentTypeId:
      m.document?.documentTypeId ??
      m.requirement?.documentTypeId ??
      m.template?.documentTypeId ??
      '',
    decision: 'accepted',
    purpose: 'collection',
    recipientEmail: snapshot.patients.find((p) => p.id === m.patientId)?.email ?? '',
    dueAt: date,
    expiresAt: '',
    documentTypeIds: m.requirement?.id ?? '',
    title: m.template?.name ?? m.template?.title ?? '',
    content: latestTemplate?.content ?? '',
    fields: (
      latestTemplate?.fields ??
      (Array.isArray(latestTemplate?.fieldSchema)
        ? (latestTemplate.fieldSchema as Array<{ label: string }>)
        : [])
    )
      .map((f) => f.label)
      .join('\n'),
    appointmentId: m.appointment?.id ?? '',
    requirementIds:
      m.requirement?.id ??
      (m.appointment?.requirements ?? [])
        .filter(
          (r) => r.documentTypeId === m.document?.documentTypeId && r.lifecycleState !== 'waived',
        )
        .map((r) => r.id)
        .join(','),
  }));
  const [templateFields, setTemplateFields] = useState<TemplateField[]>(
    () =>
      latestTemplate?.fields ??
      (Array.isArray(latestTemplate?.fieldSchema)
        ? (latestTemplate.fieldSchema as TemplateField[])
        : []),
  );
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const [slots, setSlots] = useState<Array<{ startsAt?: string; scheduledAt?: string }>>([]);
  const [availabilityBusy, setAvailabilityBusy] = useState(false);
  const [availabilityChecked, setAvailabilityChecked] = useState(false);
  const availabilityRequest = useRef<AbortController | null>(null);
  const availabilitySequence = useRef(0);
  useEffect(
    () => () => {
      availabilityRequest.current?.abort();
      availabilitySequence.current++;
    },
    [],
  );
  const attempt = useRef({ fingerprint: '', key: crypto.randomUUID() });
  const set = (name: string, value: string) => {
    if (['providerId', 'scheduledAt', 'durationMinutes'].includes(name)) {
      availabilityRequest.current?.abort();
      availabilitySequence.current++;
      setSlots([]);
      setAvailabilityBusy(false);
      setAvailabilityChecked(false);
    }
    setValues((current) => ({
      ...current,
      [name]: value,
      ...(name === 'patientId'
        ? { recipientEmail: snapshot.patients.find((p) => p.id === value)?.email ?? '' }
        : {}),
    }));
  };
  const field = (name: string, label: string, type = 'text', required = false, hint?: string) => (
    <Field
      name={name}
      label={label}
      values={values}
      set={set}
      type={type}
      required={required}
      hint={hint}
    />
  );
  const patientField = (
    <Field name="patientId" label={t('workflow.text.patient')} values={values} set={set} required>
      <option value="">{t('workflow.text.chooseAPatient')}</option>
      {m.appointment &&
        !snapshot.patients.some((patient) => patient.id === m.appointment!.patientId) && (
          <option value={m.appointment.patientId}>{patientName(m.appointment.patient)}</option>
        )}
      {snapshot.patients.map((p) => (
        <option value={p.id} key={p.id}>
          {patientName(p)}
        </option>
      ))}
    </Field>
  );
  const documentTypeField = (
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
  const titles: Record<OpenModal['kind'], string> = {
    patient: m.patient ? t('workflow.text.aLittleUpdate') : t('workflow.text.aNewFaceAWarmWelcome'),
    booking: m.appointment ? t('workflow.text.updateThisAppointment') : t('workflow.booking.title'),
    upload: m.document ? t('workflow.text.aFreshVersion') : t('workflow.text.addADocument'),
    review: t('workflow.text.giveThisVersionALook'),
    archive: t('workflow.text.archiveThisDocument'),
    restore: t('workflow.text.restoreThisDocument'),
    cancel: t('workflow.text.cancelThisAppointment'),
    request: t('workflow.text.aLittleHelpGettingReady'),
    template: m.template ? t('workflow.text.aNewDraft') : t('workflow.text.createAFamiliarWelcome'),
    prepare: t('workflow.text.prepareAPatientDocument'),
    waiver: t('workflow.text.waiveThisRequirement'),
    revoke: t('workflow.text.revokeThisWaiver'),
    'request-cancel': t('workflow.text.cancelThisRequest'),
    reconcile: t('workflow.text.updateThisVisitSChecklist'),
    evidence: t('workflow.text.useAnExistingDocumentMessage'),
  };
  const descriptions: Partial<Record<OpenModal['kind'], string>> = {
    booking: t('workflow.booking.description'),
    upload: t('workflow.text.pdfJPEGOrPNGUpTo10MBFilesAreCheckedBeforeStaffCanReviewThem'),
    review: t(
      'workflow.text.yourDecisionAppliesToThisExactVersionRejectedDocumentsDoNotSatisfyReadiness',
    ),
    archive: t('workflow.text.theFileAndItsHistoryStayPreservedRequirementsMayNeedNewEvidence'),
    restore: t('workflow.text.restoringKeepsAllEarlierVersionsAndReviewHistory'),
    cancel: t('workflow.text.thisRecordsTheCancellationAndUpdatesRelatedWork'),
    template: t('workflow.text.publishedVersionsStayIntactAddTheFieldsPatientsOrStaffWillComplete'),
    prepare: t('workflow.text.theServerWillRenderADocumentFromThePublishedTemplateAndTheseAnswers'),
    request: t(
      'workflow.text.createASecurePatientRequestThenConfirmDeliveryStatusInThePatientProfile',
    ),
    reconcile: t(
      'workflow.text.currentPublishedRulesReplaceThisVisitSSnapshotExistingEvidenceIsRecheckedRequirementsMayBecomeIncomplete',
    ),
    evidence: t(
      'workflow.text.theServerChecksTheDocumentSPatientTypeReviewSignatureAgeAndReusePolicyBeforeAttachingIt',
    ),
    waiver: t(
      'workflow.text.includeAReasonAWaiverChangesReadinessAndLeavesAPermanentActivityRecord',
    ),
    revoke: t('workflow.text.includeAReasonThisRequirementWillNeedEvidenceAgain'),
  };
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
      ...(m.kind === 'template' ? { templateFields: JSON.stringify(templateFields) } : {}),
    };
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
  async function availability() {
    availabilityRequest.current?.abort();
    const controller = new AbortController();
    availabilityRequest.current = controller;
    const sequence = ++availabilitySequence.current;
    setAvailabilityBusy(true);
    setAvailabilityChecked(false);
    setSlots([]);
    setError('');
    try {
      const result = await loadWorkflowAvailability(
        adapter,
        {
          providerId: values.providerId,
          date: values.scheduledAt.slice(0, 10),
          durationMinutes: Number(values.durationMinutes),
          excludeAppointmentId: m.appointment?.id,
        },
        controller.signal,
      );
      if (!controller.signal.aborted && sequence === availabilitySequence.current) {
        setSlots(result.slots ?? []);
        setAvailabilityChecked(true);
      }
    } catch (cause) {
      if (!controller.signal.aborted && sequence === availabilitySequence.current) {
        setError(
          cause instanceof WorkflowInputError
            ? cause.message
            : uiError(cause, 'workflow.text.availabilityCouldNotBeLoaded'),
        );
      }
    } finally {
      if (!controller.signal.aborted && sequence === availabilitySequence.current) {
        setAvailabilityBusy(false);
      }
    }
  }
  const schema = latestTemplate?.fieldSchema as
    | { fields?: Array<{ key: string; label: string; type?: string; required?: boolean }> }
    | undefined;
  const prepareFields =
    latestTemplate?.fields ??
    (Array.isArray(latestTemplate?.fieldSchema)
      ? (latestTemplate.fieldSchema as Array<{
          key: string;
          label: string;
          type?: string;
          required?: boolean;
        }>)
      : schema?.fields) ??
    [];
  return (
    <Modal
      className={m.kind === 'booking' ? 'wf-booking-dialog' : undefined}
      title={titles[m.kind]}
      description={
        descriptions[m.kind] ??
        t('workflow.text.addTheDetailsBelowRequiredFieldsAreMarkedWithAnAsterisk')
      }
      onClose={onClose}
      busy={busy}
    >
      <form
        className={`wf-form${m.kind === 'booking' ? ' wf-booking-form' : ''}`}
        onSubmit={submit}
      >
        {error && (
          <div className="wf-notice wf-error" role="alert">
            {localizeNotice(t, error)}
          </div>
        )}
        <fieldset disabled={busy}>
          {m.kind === 'reconcile' && (
            <label className="wf-checkbox">
              <input
                type="checkbox"
                required
                checked={values.apply === 'yes'}
                onChange={(e) => set('apply', e.target.checked ? 'yes' : '')}
              />
              {t('workflow.text.replaceThisVisitSChecklistWithTheCurrentPublishedRules')}
            </label>
          )}
          {m.kind === 'evidence' && (
            <Field
              name="documentVersionId"
              label={t('workflow.text.eligibleDocumentVersion')}
              values={values}
              set={set}
              required
            >
              <option value="">{t('workflow.text.chooseAnEligibleDocument')}</option>
              {snapshot.documents
                .filter(
                  (d) =>
                    !d.archivedAt &&
                    d.documentTypeId === m.requirement?.documentTypeId &&
                    d.patientId === m.patientId &&
                    d.currentVersion?.status === 'available' &&
                    (m.requirement?.reviewRequired === false ||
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
          )}
          {m.kind === 'patient' && (
            <div className="wf-form-grid">
              {field('firstName', t('workflow.text.firstName'), 'text', true)}
              {field('lastName', t('workflow.text.lastName'), 'text', true)}
              {field('email', t('workflow.text.email'), 'email')}
              {field('phone', t('workflow.text.phone'), 'tel')}
              {field('dateOfBirth', t('workflow.text.dateOfBirth'), 'date')}
            </div>
          )}
          {m.kind === 'booking' && (
            <>
              {patientField}
              <div className="wf-form-grid">
                <Field
                  name="providerId"
                  label={t('workflow.text.provider')}
                  values={values}
                  set={set}
                  required
                >
                  <option value="">{t('workflow.text.chooseAProvider')}</option>
                  {snapshot.providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Field>
                <Field
                  name="visitTypeId"
                  label={t('workflow.text.visitType')}
                  values={values}
                  set={(name, value) => {
                    set(name, value);
                    const duration = snapshot.visitTypes.find(
                      (v) => v.id === value,
                    )?.defaultDurationMinutes;
                    if (duration) {
                      set('durationMinutes', String(duration));
                    }
                  }}
                  required
                >
                  <option value="">{t('workflow.text.chooseAVisitType')}</option>
                  {snapshot.visitTypes.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </Field>
              </div>
              <section
                className="wf-booking-schedule"
                aria-label={t('workflow.booking.appointmentTime')}
              >
                <div className="wf-booking-schedule-heading">
                  <Icon name="calendar" />
                  <h3>{t('workflow.booking.appointmentTime')}</h3>
                </div>
                <div className="wf-form-grid wf-booking-time-grid">
                  {field('scheduledAt', t('workflow.text.dateAndTime'), 'datetime-local', true)}
                  {field('durationMinutes', t('workflow.text.durationInMinutes'), 'number', true)}
                </div>
                <p className="wf-booking-zone">{t('workflow.labels.locationTime', { zone })}</p>
                <button
                  type="button"
                  className="wf-button wf-booking-availability"
                  onClick={() => void availability()}
                  disabled={availabilityBusy || !values.providerId}
                >
                  <Icon name="clock" />
                  <span>
                    {availabilityBusy ? (
                      <AccessLoading label={t('workflow.text.checkingAvailability')} inline />
                    ) : !values.providerId ? (
                      t('workflow.booking.chooseProvider')
                    ) : (
                      t('workflow.booking.checkAvailability')
                    )}
                  </span>
                  <Icon name="arrow" />
                </button>
                {availabilityChecked && !slots.length && (
                  <p className="wf-muted" role="status">
                    {t('workflow.today.noAvailableTimes')}
                  </p>
                )}
                {slots.length > 0 && (
                  <div className="wf-actions wf-booking-slots">
                    {slots.map((slot, index) => (
                      <button
                        type="button"
                        className="wf-button"
                        key={index}
                        onClick={() =>
                          set('scheduledAt', localInput(slot.startsAt ?? slot.scheduledAt!, zone))
                        }
                      >
                        {dateTime(slot.startsAt ?? slot.scheduledAt, zone)}
                      </button>
                    ))}
                  </div>
                )}
              </section>
              <label className="wf-field wf-booking-notes">
                <span>
                  {t('workflow.text.reasonForVisit')}
                  <small>{t('workflow.booking.optional')}</small>
                </span>
                <textarea
                  aria-label={t('workflow.text.reasonForVisit')}
                  name="reason"
                  value={values.reason}
                  onChange={(event) => set('reason', event.target.value)}
                  rows={3}
                  placeholder={t('workflow.booking.notesPlaceholder')}
                />
              </label>
            </>
          )}
          {m.kind === 'upload' && (
            <>
              {patientField}
              {documentTypeField}
              <label className="wf-field">
                {t('workflow.text.file')}
                <input
                  aria-label={t('workflow.text.fileLabel')}
                  type="file"
                  accept="application/pdf,image/jpeg,image/png"
                  required
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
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
              {m.document && (
                <div className="wf-notice">
                  {t('workflow.document.replacementDescription', {
                    title: m.document.title ?? t('workflow.text.document'),
                  })}
                </div>
              )}
            </>
          )}
          {m.kind === 'review' && (
            <>
              <div className="wf-notice">
                {t('workflow.document.version', {
                  version: formatNumber(
                    m.document ? (docVersion(m.document, m.versionId)?.versionNumber ?? 1) : 1,
                  ),
                })}{' '}
                ·{' '}
                {m.document &&
                  (docVersion(m.document, m.versionId)?.originalFilename ??
                    docVersion(m.document, m.versionId)?.fileName ??
                    t('workflow.text.document'))}
              </div>
              <Field
                name="decision"
                label={t('workflow.text.reviewDecision')}
                values={values}
                set={set}
                required
              >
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
                      a.patientId === m.document?.patientId &&
                      !['cancelled', 'completed', 'no_show'].includes(a.status),
                  )
                  .flatMap((a) =>
                    (a.requirements ?? [])
                      .filter(
                        (r) =>
                          r.documentTypeId === m.document?.documentTypeId &&
                          r.lifecycleState !== 'waived',
                      )
                      .map((req) => (
                        <label className="wf-checkbox" key={req.id}>
                          <input
                            type="checkbox"
                            checked={(values.requirementIds ?? '').split(',').includes(req.id)}
                            onChange={(e) => {
                              const ids = (values.requirementIds ?? '').split(',').filter(Boolean);
                              set(
                                'requirementIds',
                                e.target.checked
                                  ? [...ids, req.id].join(',')
                                  : ids.filter((id) => id !== req.id).join(','),
                              );
                            }}
                          />
                          {req.labelSnapshot ?? req.label} · {dateTime(a.scheduledAt, zone, true)}
                        </label>
                      )),
                  )}
                <small>{t('workflow.text.evidenceReuseRulesAreCheckedForEachSelectedVisit')}</small>
              </div>
              {field(
                'reason',
                t('workflow.text.reviewNote'),
                'textarea',
                values.decision === 'replacement_required' ||
                  !!(m.document && docVersion(m.document, m.versionId)?.review),
              )}
            </>
          )}
          {['archive', 'restore', 'waiver', 'revoke', 'request-cancel'].includes(m.kind) && (
            <Field
              name="reason"
              label={t('workflow.text.reason')}
              values={values}
              set={set}
              required
            >
              <option value="">{t('workflow.text.chooseAReason')}</option>
              {(m.kind === 'waiver'
                ? [
                    ['not_applicable', t('workflow.text.notApplicableToThisVisit')],
                    ['clinician_directed', t('workflow.text.clinicianDirectedException')],
                    ['patient_declined', t('workflow.text.patientDeclined')],
                  ]
                : m.kind === 'revoke'
                  ? [
                      ['entered_in_error', t('workflow.text.waiverEnteredInError')],
                      ['policy_change', t('workflow.text.requirementsChanged')],
                      ['new_evidence_needed', t('workflow.text.newEvidenceIsNeeded')],
                    ]
                  : m.kind === 'archive'
                    ? [
                        ['duplicate', t('workflow.text.duplicateDocument')],
                        ['superseded', t('workflow.text.supersededDocument')],
                        ['entered_in_error', t('workflow.text.addedInError')],
                      ]
                    : m.kind === 'restore'
                      ? [
                          ['archived_in_error', t('workflow.text.archivedInError')],
                          ['needed_for_care', t('workflow.text.neededForCurrentCare')],
                        ]
                      : [
                          ['no_longer_needed', t('workflow.text.noLongerNeeded')],
                          ['entered_in_error', t('workflow.text.createdInError')],
                          ['patient_requested', t('workflow.text.patientRequested')],
                        ]
              ).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Field>
          )}
          {m.kind === 'cancel' && (
            <>
              <Field
                name="reasonCode"
                label={t('workflow.text.cancellationReason')}
                values={values}
                set={set}
                required
              >
                <option value="patient_requested">{t('workflow.text.patientRequested')}</option>
                <option value="provider_unavailable">
                  {t('workflow.text.providerUnavailable')}
                </option>
                <option value="scheduling_error">{t('workflow.text.schedulingError')}</option>
                <option value="other">{t('workflow.text.other')}</option>
              </Field>
              {field('reason', t('workflow.text.additionalDetails'), 'textarea', true)}
            </>
          )}
          {m.kind === 'request' && (
            <>
              {patientField}
              <Field
                name="purpose"
                label={t('workflow.text.requestPurpose')}
                values={values}
                set={set}
              >
                <option value="collection">{t('workflow.text.collectDocuments')}</option>
                <option value="signature">{t('workflow.text.requestSignature')}</option>
              </Field>
              {field('recipientEmail', t('workflow.text.recipientEmail'), 'email', true)}
              <Field
                name="appointmentId"
                label={t('workflow.text.relatedAppointment')}
                values={values}
                set={set}
              >
                <option value="">{t('workflow.text.noAppointment')}</option>
                {snapshot.appointments
                  .filter(
                    (a) =>
                      a.patientId === values.patientId &&
                      !['cancelled', 'completed', 'no_show'].includes(a.status),
                  )
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {dateTime(a.scheduledAt, zone, true)} ·{' '}
                      {a.reason ?? t('workflow.text.appointment')}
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
                        onChange={(e) => {
                          const ids = values.documentTypeIds.split(',').filter(Boolean);
                          set(
                            'documentTypeIds',
                            e.target.checked
                              ? [...ids, req.id].join(',')
                              : ids.filter((id) => id !== req.id).join(','),
                          );
                        }}
                      />
                      {req.labelSnapshot ?? req.label ?? t('workflow.text.requiredDocument')}
                    </label>
                  ))}
              </div>
              {values.purpose === 'signature' && (
                <Field
                  name="sourceDocumentVersionId"
                  label={t('workflow.text.documentToSign')}
                  values={values}
                  set={set}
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
                {field('dueAt', t('workflow.text.dueDate'), 'date')}
                {field('expiresAt', t('workflow.text.linkExpires'), 'date')}
              </div>
            </>
          )}
          {m.kind === 'template' && (
            <>
              {field('title', t('workflow.text.templateTitle'), 'text', true)}
              {documentTypeField}
              {field('content', t('workflow.text.documentText'), 'textarea', true)}
              <div className="wf-field-editor">
                <h3>{t('workflow.text.documentFields')}</h3>
                {templateFields.map((item, index) => (
                  <div className="wf-field-editor-row" key={item.key}>
                    <div className="wf-form-grid">
                      <label className="wf-field">
                        {t('workflow.text.fieldLabel')}
                        <input
                          aria-label={t('workflow.template.fieldLabel', { number: index + 1 })}
                          value={item.label}
                          required
                          maxLength={120}
                          onChange={(e) =>
                            setTemplateFields((current) =>
                              current.map((f, i) =>
                                i === index ? { ...f, label: e.target.value } : f,
                              ),
                            )
                          }
                        />
                      </label>
                      <label className="wf-field">
                        {t('workflow.text.answerType')}
                        <select
                          aria-label={t('workflow.template.fieldType', { number: index + 1 })}
                          value={item.type}
                          onChange={(e) =>
                            setTemplateFields((current) =>
                              current.map((f, i) =>
                                i === index
                                  ? {
                                      ...f,
                                      type: e.target.value,
                                      ...(e.target.value === 'select'
                                        ? {
                                            options: [
                                              t('workflow.text.option1'),
                                              t('workflow.text.option2'),
                                            ],
                                          }
                                        : {}),
                                    }
                                  : f,
                              ),
                            )
                          }
                        >
                          {[
                            ['text', t('workflow.text.shortText')],
                            ['textarea', t('workflow.text.longText')],
                            ['date', t('workflow.text.date')],
                            ['checkbox', t('workflow.text.checkbox')],
                            ['select', t('workflow.text.choiceList')],
                            ['typed_signature', t('workflow.text.signature')],
                          ].map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {item.type === 'select' && (
                      <label className="wf-field">
                        {t('workflow.text.choicesOnePerLine')}
                        <textarea
                          value={(item.options ?? []).join('\n')}
                          onChange={(e) =>
                            setTemplateFields((current) =>
                              current.map((f, i) =>
                                i === index ? { ...f, options: e.target.value.split('\n') } : f,
                              ),
                            )
                          }
                        />
                      </label>
                    )}
                    <div className="wf-actions">
                      <label className="wf-checkbox">
                        <input
                          type="checkbox"
                          checked={item.required === true}
                          onChange={(e) =>
                            setTemplateFields((current) =>
                              current.map((f, i) =>
                                i === index ? { ...f, required: e.target.checked } : f,
                              ),
                            )
                          }
                        />
                        {t('workflow.text.required')}
                      </label>
                      <button
                        type="button"
                        className="wf-link wf-danger"
                        onClick={() =>
                          setTemplateFields((current) => current.filter((_, i) => i !== index))
                        }
                      >
                        {t('workflow.text.removeField')}
                      </button>
                    </div>
                  </div>
                ))}
                <button
                  className="wf-button"
                  type="button"
                  onClick={() =>
                    setTemplateFields((current) => [
                      ...current,
                      {
                        key: `field_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`,
                        label: '',
                        type: 'text',
                        required: true,
                      },
                    ])
                  }
                >
                  {t('workflow.text.addField')}
                </button>
              </div>
            </>
          )}
          {m.kind === 'prepare' && (
            <>
              {patientField}
              {prepareFields
                .filter((f) => !f.type?.includes('signature'))
                .map((f) =>
                  f.type === 'checkbox' ? (
                    <label className="wf-checkbox" key={f.key}>
                      <input
                        type="checkbox"
                        required={f.required}
                        checked={values[`answer_${f.key}`] === 'true'}
                        onChange={(e) =>
                          set(`answer_${f.key}`, e.target.checked ? 'true' : 'false')
                        }
                      />
                      {f.label}
                    </label>
                  ) : f.type === 'select' ? (
                    <Field
                      key={f.key}
                      name={`answer_${f.key}`}
                      label={f.label}
                      values={values}
                      set={set}
                      required={f.required}
                    >
                      <option value="">{t('workflow.text.chooseAnAnswer')}</option>
                      {((f as TemplateField).options ?? []).map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </Field>
                  ) : (
                    <Field
                      key={f.key}
                      name={`answer_${f.key}`}
                      label={f.label}
                      values={values}
                      set={set}
                      type={
                        f.type === 'textarea' ? 'textarea' : f.type === 'date' ? 'date' : 'text'
                      }
                      required={f.required}
                    />
                  ),
                )}
            </>
          )}
        </fieldset>
        <footer className="wf-dialog-footer">
          <button type="button" className="wf-button" onClick={onClose} disabled={busy}>
            {t('workflow.text.cancel')}
          </button>
          <button
            type="submit"
            className={`wf-button ${['cancel', 'archive', 'request-cancel'].includes(m.kind) ? 'wf-destructive' : 'wf-primary'}`}
            disabled={busy}
          >
            {busy ? (
              <AccessLoading label={t('workflow.text.saving')} inline />
            ) : m.kind === 'booking' && !m.appointment ? (
              t('workflow.booking.submit')
            ) : m.kind === 'upload' ? (
              t('workflow.text.uploadDocument')
            ) : m.kind === 'request' ? (
              t('workflow.text.createRequest')
            ) : m.kind === 'review' ? (
              t('workflow.text.saveReview')
            ) : m.kind === 'cancel' ? (
              t('workflow.text.cancelAppointment')
            ) : m.kind === 'template' ? (
              t('workflow.text.saveDraft')
            ) : m.kind === 'prepare' ? (
              t('workflow.text.prepareDocument')
            ) : (
              t('workflow.text.saveChanges')
            )}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
