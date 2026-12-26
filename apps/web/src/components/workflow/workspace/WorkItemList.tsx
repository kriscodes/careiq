'use client';

import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import type { WorkItem, WorkflowSnapshot } from '@/lib/api/workflow';
import { Badge, Empty } from './WorkspaceParts';
import { useRecordLabels } from './use-record-labels';
import type { PermissionCheck } from './workspace-model';

export function WorkItemList({
  snapshot,
  preview,
  currentUserId,
  busy,
  can,
  onOpen,
  onAssign,
  more,
}: {
  snapshot: WorkflowSnapshot;
  preview?: boolean;
  currentUserId?: string;
  busy: boolean;
  can: PermissionCheck;
  onOpen: (work: WorkItem) => void;
  onAssign: (work: WorkItem, assigneeUserId: string | null) => void;
  more: ReactNode;
}) {
  const { t, formatNumber } = useI18n();
  const { pretty, patientName } = useRecordLabels();
  return (
    <>
      <div className="wf-section-head">
        <h2>{t('workflow.text.aLittleAttention')}</h2>
        <Badge>
          {formatNumber(
            snapshot.summary?.openWorkItems ??
              snapshot.workItems.filter((w) => w.state !== 'completed').length,
          )}
        </Badge>
      </div>
      {snapshot.workItems
        .filter((w) => !['completed', 'cancelled'].includes(w.state ?? w.status ?? ''))
        .map((work) => (
          <article className="wf-task" key={work.id}>
            <Badge tone={work.priority === 'high' ? 'attention' : 'neutral'}>
              {pretty(work.kind)}
            </Badge>
            <h3>
              {preview && work.title === 'Review Alex’s insurance card'
                ? t('workflow.demo.reviewInsurance')
                : preview && work.title === 'Collect Sam’s consent'
                  ? t('workflow.demo.collectConsent')
                  : (work.title ?? pretty(work.kind))}
            </h3>
            <p>{patientName(snapshot.patients.find((p) => p.id === work.patientId))}</p>
            <button className="wf-link" onClick={() => onOpen(work)}>
              {t('workflow.text.takeALook')}
            </button>
            {can('workManage') && currentUserId && (
              <button
                className="wf-link"
                disabled={busy}
                onClick={() =>
                  onAssign(work, work.assigneeUserId === currentUserId ? null : currentUserId)
                }
              >
                {work.assigneeUserId === currentUserId
                  ? t('workflow.text.removeMyAssignment')
                  : t('workflow.text.assignToMe')}
              </button>
            )}
          </article>
        ))}
      {!snapshot.workItems.length && (
        <Empty title={t('workflow.text.youReAllCaughtUp')}>
          {t('workflow.text.newWorkWillAppearHereAsItArrives')}
        </Empty>
      )}
      {more}
    </>
  );
}
