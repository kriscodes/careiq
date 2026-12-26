'use client';

import { AccessLoading } from '@/components/access/AccessLoading';
import { localizeNotice } from '@/i18n/notice';
import { useI18n } from '@/i18n/provider';
import type { TemplateVersion, WorkflowSnapshot, WorkflowTemplate } from '@/lib/api/workflow';
import { Modal } from '../../Modal';
import { Badge } from './WorkspaceParts';
import { useRecordLabels } from './use-record-labels';
import type { OpenModal, PermissionCheck } from './workspace-model';

export function TemplateDialog({
  template,
  snapshot,
  error,
  busy,
  pageBusy,
  can,
  onClose,
  onOpenModal,
  onOpenStudio,
  onPublish,
  onLoadHistory,
}: {
  template: WorkflowTemplate;
  snapshot: WorkflowSnapshot;
  error: string;
  busy: boolean;
  pageBusy: string;
  can: PermissionCheck;
  onClose: () => void;
  onOpenModal: (modal: OpenModal) => void;
  onOpenStudio: (tab?: string) => void;
  onPublish: (version: TemplateVersion) => void;
  onLoadHistory: () => void;
}) {
  const { t, formatNumber } = useI18n();
  const { pretty } = useRecordLabels();
  return (
    <Modal
      title={template.name ?? template.title ?? t('workflow.text.template')}
      description={t('workflow.text.publishedVersionsArePreservedEditsCreateANewDraft')}
      busy={busy}
      onClose={() => !busy && onClose()}
    >
      <div className="wf-modal-content">
        {error && (
          <div className="wf-notice wf-error" role="alert">
            {localizeNotice(t, error)}
          </div>
        )}
        {template.versions?.map((version) => (
          <article className="wf-request" key={version.id}>
            <div className="wf-section-head">
              <h3>
                {t('workflow.document.version', {
                  version: formatNumber(version.versionNumber ?? 1),
                })}
              </h3>
              <Badge>{pretty(version.state ?? version.status ?? 'draft')}</Badge>
            </div>
            <p className="wf-prewrap">{version.content}</p>
            {can('configuration.manage', template) && version.state !== 'published' && (
              <button className="wf-button" disabled={busy} onClick={() => onPublish(version)}>
                {t('workflow.text.publishThisVersion')}
              </button>
            )}
          </article>
        ))}
        {snapshot.relatedPagination?.templateVersions?.[template.id]?.hasMore && (
          <button className="wf-button" disabled={!!pageBusy} onClick={onLoadHistory}>
            {pageBusy ? (
              <AccessLoading label={t('workflow.text.loading')} inline />
            ) : (
              t('workflow.text.loadEarlierVersions')
            )}
          </button>
        )}
        <div className="wf-actions">
          <button className="wf-button wf-primary" onClick={() => onOpenStudio()}>
            {t('workflow.studio.open')}
          </button>
          {can('configuration.manage', template) && (
            <button
              className="wf-button"
              onClick={() => {
                if (template.versions?.some((version) => version.schemaVersion === 2)) {
                  onOpenStudio();
                } else {
                  onOpenModal({ kind: 'template', template });
                }
              }}
            >
              {t('workflow.text.createNewDraft')}
            </button>
          )}
          {can('document.upload') && (
            <button
              className="wf-button wf-primary"
              disabled={!template.publishedVersionId}
              onClick={() => {
                if (
                  template.versions?.find((version) => version.id === template.publishedVersionId)
                    ?.schemaVersion === 2
                ) {
                  onOpenStudio('signing');
                } else {
                  onOpenModal({ kind: 'prepare', template });
                }
              }}
            >
              {t('workflow.text.prepareForPatient')}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
