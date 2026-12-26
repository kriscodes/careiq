'use client';

import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import type { Requirement } from '@/lib/api/workflow';
import { hasRequirementActions, type PermissionCheck } from './workspace-model';

export function RequirementRow({
  requirement,
  label,
  status,
  busy,
  can,
  onOpenActions,
}: {
  requirement: Requirement;
  label?: string;
  status: ReactNode;
  busy: boolean;
  can: PermissionCheck;
  onOpenActions: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="wf-check-row">
      <span aria-hidden="true">
        {['satisfied', 'waived'].includes(requirement.progressState ?? '') ? '✓' : '○'}
      </span>
      <div>
        <strong>{label}</strong>
        <small>{status}</small>
      </div>
      {hasRequirementActions(can, requirement) && (
        <button
          className="wf-link"
          aria-label={t('workflow.labels.actionsFor', {
            document: label ?? t('workflow.text.visitDocument'),
          })}
          aria-haspopup="dialog"
          disabled={busy}
          onClick={onOpenActions}
        >
          {t('workflow.text.actions')}
          <span aria-hidden="true">→</span>
        </button>
      )}
    </div>
  );
}
