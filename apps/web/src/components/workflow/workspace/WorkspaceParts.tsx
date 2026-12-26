'use client';

import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import type { WorkflowAppointment } from '@/lib/api/workflow';
import { workflowReadiness } from '../workflow-i18n';

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: string }) {
  return (
    <span className="wf-badge" data-tone={tone}>
      {children}
    </span>
  );
}

export function ReadinessStrip({
  appointment,
  compact = false,
}: {
  appointment: WorkflowAppointment;
  compact?: boolean;
}) {
  const { t, locale, formatNumber } = useI18n();
  const readiness = appointment.readiness;
  const state =
    (readiness?.needsReviewCount ?? 0) > 0 && !readiness?.missingCount
      ? 'needs_review'
      : (readiness?.status ?? readiness?.state);
  const done =
    (readiness?.satisfiedCount ?? readiness?.satisfied ?? readiness?.ready ?? 0) +
    (readiness?.waivedCount ?? 0);
  const total = readiness?.requiredCount ?? readiness?.total;
  return (
    <div className={`wf-readiness${compact ? ' compact' : ''}`} data-state={state}>
      <span className="wf-status-dot" />
      <span>{workflowReadiness(locale, readiness)}</span>
      {typeof total === 'number' && (
        <small>
          {t('workflow.readiness.count', { done: formatNumber(done), total: formatNumber(total) })}
        </small>
      )}
    </div>
  );
}

export function WorkflowMoreButton({
  label,
  disabled,
  collection,
  onLoad,
}: {
  label: ReactNode;
  disabled: boolean;
  collection: string;
  onLoad: (collection: string) => void;
}) {
  return (
    <button
      type="button"
      className="wf-button"
      disabled={disabled}
      onClick={() => onLoad(collection)}
    >
      {label}
    </button>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="wf-empty">
      <span aria-hidden="true">✧</span>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}
