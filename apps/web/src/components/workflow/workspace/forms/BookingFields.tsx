'use client';

import { Icon } from '@/components/Icon';
import { AccessLoading } from '@/components/access/AccessLoading';
import { useI18n } from '@/i18n/provider';
import type { WorkflowAdapter } from '@/lib/api/workflow';
import { useRecordLabels } from '../use-record-labels';
import { localInput } from '../workspace-model';
import { Field, type FormSectionProps, PatientField } from './FormField';
import { useAvailability } from './use-availability';

export function BookingFields({
  adapter,
  onError,
  ...form
}: FormSectionProps & { adapter: WorkflowAdapter; onError: (message: string) => void }) {
  const { t } = useI18n();
  const { dateTime } = useRecordLabels();
  const { modal, snapshot, values, set } = form;
  const zone = snapshot.timeZone;
  const availability = useAvailability(adapter, modal.appointment?.id, onError);
  const change = (name: string, value: string) => {
    if (['providerId', 'scheduledAt', 'durationMinutes'].includes(name)) {
      availability.reset();
    }
    set(name, value);
  };
  const input = { values, set: change };
  return (
    <>
      <PatientField {...form} />
      <div className="wf-form-grid">
        <Field name="providerId" label={t('workflow.text.provider')} {...input} required>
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
            change(name, value);
            const duration = snapshot.visitTypes.find(
              (v) => v.id === value,
            )?.defaultDurationMinutes;
            if (duration) {
              change('durationMinutes', String(duration));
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
      <section className="wf-booking-schedule" aria-label={t('workflow.booking.appointmentTime')}>
        <div className="wf-booking-schedule-heading">
          <Icon name="calendar" />
          <h3>{t('workflow.booking.appointmentTime')}</h3>
        </div>
        <div className="wf-form-grid wf-booking-time-grid">
          <Field
            name="scheduledAt"
            label={t('workflow.text.dateAndTime')}
            type="datetime-local"
            {...input}
            required
          />
          <Field
            name="durationMinutes"
            label={t('workflow.text.durationInMinutes')}
            type="number"
            {...input}
            required
          />
        </div>
        <p className="wf-booking-zone">{t('workflow.labels.locationTime', { zone })}</p>
        <button
          type="button"
          className="wf-button wf-booking-availability"
          onClick={() => void availability.check(values)}
          disabled={availability.busy || !values.providerId}
        >
          <Icon name="clock" />
          <span>
            {availability.busy ? (
              <AccessLoading label={t('workflow.text.checkingAvailability')} inline />
            ) : !values.providerId ? (
              t('workflow.booking.chooseProvider')
            ) : (
              t('workflow.booking.checkAvailability')
            )}
          </span>
          <Icon name="arrow" />
        </button>
        {availability.checked && !availability.slots.length && (
          <p className="wf-muted" role="status">
            {t('workflow.today.noAvailableTimes')}
          </p>
        )}
        {availability.slots.length > 0 && (
          <div className="wf-actions wf-booking-slots">
            {availability.slots.map((slot, index) => (
              <button
                type="button"
                className="wf-button"
                key={index}
                onClick={() =>
                  change('scheduledAt', localInput(slot.startsAt ?? slot.scheduledAt!, zone))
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
          onChange={(event) => change('reason', event.target.value)}
          rows={3}
          placeholder={t('workflow.booking.notesPlaceholder')}
        />
      </label>
    </>
  );
}
