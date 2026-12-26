import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/i18n/provider';
import { loadWorkflowAvailability, type WorkflowAdapter } from '@/lib/api/workflow';
import { WorkflowInputError } from '../../workflow-i18n';
import type { FormValues } from '../workspace-model';

/** Open times for the chosen provider. Changing the booking or closing the form drops late results. */
export function useAvailability(
  adapter: WorkflowAdapter,
  excludeAppointmentId: string | undefined,
  onError: (message: string) => void,
) {
  const { uiError } = useI18n();
  const [slots, setSlots] = useState<Array<{ startsAt?: string; scheduledAt?: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const request = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  useEffect(
    () => () => {
      request.current?.abort();
      sequence.current++;
    },
    [],
  );
  function reset() {
    request.current?.abort();
    sequence.current++;
    setSlots([]);
    setBusy(false);
    setChecked(false);
  }
  async function check(values: FormValues) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const attempt = ++sequence.current;
    const isCurrent = () => !controller.signal.aborted && attempt === sequence.current;
    setBusy(true);
    setChecked(false);
    setSlots([]);
    onError('');
    try {
      const result = await loadWorkflowAvailability(
        adapter,
        {
          providerId: values.providerId,
          date: values.scheduledAt.slice(0, 10),
          durationMinutes: Number(values.durationMinutes),
          excludeAppointmentId,
        },
        controller.signal,
      );
      if (isCurrent()) {
        setSlots(result.slots ?? []);
        setChecked(true);
      }
    } catch (cause) {
      if (isCurrent()) {
        onError(
          cause instanceof WorkflowInputError
            ? cause.message
            : uiError(cause, 'workflow.text.availabilityCouldNotBeLoaded'),
        );
      }
    } finally {
      if (isCurrent()) {
        setBusy(false);
      }
    }
  }
  return { slots, busy, checked, reset, check };
}
