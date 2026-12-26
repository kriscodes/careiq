'use client';

import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import type { PermissionCheck } from './workspace-model';

export function DocumentsView({
  search,
  filter,
  can,
  onSearch,
  onFilter,
  onUpload,
  children,
}: {
  search: string;
  filter: string;
  can: PermissionCheck;
  onSearch: (value: string) => void;
  onFilter: (value: string) => void;
  onUpload: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <>
      <div className="wf-toolbar">
        <label className="wf-search">
          {t('workflow.text.findADocument')}
          <input
            type="search"
            value={search}
            placeholder={t('workflow.text.searchLoadedDocumentsOrPatients')}
            onChange={(e) => onSearch(e.target.value)}
          />
        </label>
        {can('document.upload') && (
          <button className="wf-button wf-primary" onClick={onUpload}>
            {t('workflow.text.uploadDocumentLabel')}
          </button>
        )}
      </div>
      <div className="wf-filters">
        {[
          ['all', t('workflow.text.allDocuments')],
          ['review', t('workflow.text.needsReview')],
          ['archived', t('workflow.text.archived')],
        ].map(([value, label]) => (
          <button key={value} aria-pressed={filter === value} onClick={() => onFilter(value)}>
            {label}
          </button>
        ))}
      </div>
      {children}
    </>
  );
}
