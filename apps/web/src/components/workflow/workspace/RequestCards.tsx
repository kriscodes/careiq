'use client';

import { useI18n } from '@/i18n/provider';
import type { WorkflowRequest } from '@/lib/api/workflow';
import { workflowStatus } from '../workflow-i18n';
import { Badge, Empty } from './WorkspaceParts';

export function RequestCards({
  requests,
  zone,
  canSend,
  busy,
  onAction,
  onCancel,
}: {
  requests: WorkflowRequest[];
  zone: string;
  canSend: boolean;
  busy: boolean;
  onAction: (path: string, body: unknown, request: WorkflowRequest, message: string) => void;
  onCancel: (request: WorkflowRequest) => void;
}) {
  const { t, locale, formatDate } = useI18n();
  const pretty = (value?: string | null) => workflowStatus(locale, value);
  return requests.length ? (
    requests.map((request) => (
      <article className="wf-request" key={request.id}>
        <div className="wf-section-head">
          <strong>{pretty(request.purpose) || t('workflow.text.documentRequest')}</strong>
          <Badge>{pretty(request.status ?? request.state)}</Badge>
        </div>
        <p>
          {t('workflow.request.deliveryAndDue', {
            delivery: pretty(request.deliveryStatus ?? request.deliveryState ?? 'pending'),
            date: request.dueAt
              ? formatDate(request.dueAt, { timeZone: zone })
              : t('workflow.text.notSetLabel'),
          })}
        </p>
        {['open', 'pending', 'active', 'partially_completed'].includes(
          request.status ?? request.state ?? '',
        ) &&
          canSend && (
            <div className="wf-actions">
              <button
                disabled={busy}
                className="wf-button"
                onClick={() =>
                  onAction(
                    `requests/${request.id}/reminders`,
                    {},
                    request,
                    t('workflow.text.reminderRequestedCheckDeliveryStatus'),
                  )
                }
              >
                {t('workflow.text.sendReminder')}
              </button>
              <button
                disabled={busy}
                className="wf-button"
                onClick={() =>
                  onAction(
                    `requests/${request.id}/reissue`,
                    { reasonCode: 'staff_reissue' },
                    request,
                    t('workflow.text.linkReissuedPreviousSessionsWereRevoked'),
                  )
                }
              >
                {t('workflow.text.reissueLink')}
              </button>
              <button className="wf-link wf-danger" onClick={() => onCancel(request)}>
                {t('workflow.text.cancelRequest')}
              </button>
            </div>
          )}
      </article>
    ))
  ) : (
    <Empty title={t('workflow.text.noOpenRequests')}>
      {t('workflow.text.sendARequestWhenYouNeedSomethingFromThisPatient')}
    </Empty>
  );
}
