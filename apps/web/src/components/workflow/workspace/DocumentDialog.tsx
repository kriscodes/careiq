'use client';

import { AccessLoading } from '@/components/access/AccessLoading';
import { localizeNotice } from '@/i18n/notice';
import { useI18n } from '@/i18n/provider';
import type { WorkflowDocument, WorkflowSnapshot } from '@/lib/api/workflow';
import { Modal } from '../../Modal';
import { Badge } from './WorkspaceParts';
import { useRecordLabels } from './use-record-labels';
import { type OpenModal, type PermissionCheck, docVersion, documentState } from './workspace-model';

export function DocumentDialog({
  document,
  snapshot,
  error,
  secureFileUrl,
  busy,
  pageBusy,
  can,
  onClose,
  onOpenModal,
  onViewDocument,
  onMakeCurrent,
  onLoadHistory,
}: {
  document: WorkflowDocument;
  snapshot: WorkflowSnapshot;
  error: string;
  secureFileUrl: string;
  busy: boolean;
  pageBusy: string;
  can: PermissionCheck;
  onClose: () => void;
  onOpenModal: (modal: OpenModal) => void;
  onViewDocument: (document: WorkflowDocument) => void;
  onMakeCurrent: (documentVersionId: string) => void;
  onLoadHistory: () => void;
}) {
  const { t, formatNumber } = useI18n();
  const { pretty, dateTime, patientName } = useRecordLabels();
  const zone = snapshot.timeZone;
  return (
    <Modal
      title={document.title ?? t('workflow.text.document')}
      description={t('workflow.document.historyDescription', {
        patient: patientName(snapshot.patients.find((p) => p.id === document.patientId)),
      })}
      onClose={() => !busy && onClose()}
      busy={busy}
    >
      <div className="wf-modal-content">
        {error && (
          <div className="wf-notice wf-error" role="alert">
            {localizeNotice(t, error)}
          </div>
        )}
        <div className="wf-section-head">
          <Badge>{pretty(documentState(document))}</Badge>
          <span className="wf-muted">
            {t('workflow.document.revision', {
              revision: formatNumber(document.revision ?? 1),
            })}
          </span>
        </div>
        <div className="wf-document-preview">
          <span aria-hidden="true">▤</span>
          <h3>
            {docVersion(document)?.originalFilename ??
              docVersion(document)?.fileName ??
              t('workflow.text.preparedDocument')}
          </h3>
          <p>{t('workflow.text.openTheSecurelyStoredFileToReviewItsContents')}</p>
          <button
            className="wf-button"
            disabled={
              busy ||
              !docVersion(document) ||
              ['processing', 'quarantined', 'rejected_scan', 'reserved'].includes(
                docVersion(document)?.status ?? '',
              )
            }
            onClick={() => onViewDocument(document)}
          >
            {t('workflow.text.prepareSecureView')}
          </button>
          {secureFileUrl && (
            <a
              className="wf-button wf-primary"
              href={secureFileUrl}
              target="_blank"
              rel="noreferrer"
            >
              {t('workflow.text.openDocument')}
            </a>
          )}
        </div>
        <h3>{t('workflow.text.versionHistory')}</h3>
        <ol className="wf-activity">
          {(document.versions ?? [docVersion(document)].filter(Boolean)).map(
            (version, index) =>
              version && (
                <li key={version.id}>
                  <strong>
                    {t('workflow.document.version', {
                      version: formatNumber(version.versionNumber ?? index + 1),
                    })}{' '}
                    ·{' '}
                    {version.originalFilename ??
                      version.fileName ??
                      t('workflow.text.preparedDocument')}
                  </strong>
                  <small>
                    {pretty(
                      version.review?.decision ??
                        version.reviewStatus ??
                        version.status ??
                        'unreviewed',
                    )}{' '}
                    ·{' '}
                    {version.createdAt
                      ? dateTime(version.createdAt, zone, true)
                      : t('workflow.text.storedVersion')}
                  </small>
                  {version.id !== document.currentVersionId &&
                    version.status === 'available' &&
                    can('document.upload') &&
                    !document.archivedAt && (
                      <button
                        className="wf-link"
                        disabled={busy}
                        onClick={() => onMakeCurrent(version.id)}
                      >
                        {t('workflow.text.makeCurrent')}
                      </button>
                    )}
                </li>
              ),
          )}
        </ol>
        {snapshot.relatedPagination?.documentVersions?.[document.id]?.hasMore && (
          <button className="wf-button" disabled={!!pageBusy} onClick={onLoadHistory}>
            {pageBusy ? (
              <AccessLoading label={t('workflow.text.loading')} inline />
            ) : (
              t('workflow.text.loadEarlierVersions')
            )}
          </button>
        )}
        <div className="wf-actions">
          {can('document.review', document) && !document.archivedAt && (
            <button
              className="wf-button wf-primary"
              disabled={
                busy ||
                !docVersion(document) ||
                document.currentVersionId !== docVersion(document)?.id ||
                ['processing', 'quarantined', 'reserved'].includes(
                  docVersion(document)?.status ?? '',
                )
              }
              onClick={() => {
                onOpenModal({
                  kind: 'review',
                  document,
                  appointment: snapshot.appointments
                    .filter(
                      (a) =>
                        a.patientId === document.patientId &&
                        !['cancelled', 'completed', 'no_show'].includes(a.status) &&
                        a.requirements?.some((r) => r.documentTypeId === document.documentTypeId),
                    )
                    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0],
                });
              }}
            >
              {t('workflow.text.reviewThisVersion')}
            </button>
          )}
          {can('document.upload') && !document.archivedAt && (
            <button
              className="wf-button"
              onClick={() => {
                onOpenModal({
                  kind: 'upload',
                  patientId: document.patientId,
                  document,
                });
              }}
            >
              {t('workflow.text.uploadReplacement')}
            </button>
          )}
          {can('document.archive', document) && (
            <button
              className="wf-link wf-danger"
              onClick={() => {
                onOpenModal({
                  kind: document.archivedAt ? 'restore' : 'archive',
                  document,
                });
              }}
            >
              {document.archivedAt
                ? t('workflow.text.restoreDocument')
                : t('workflow.text.archiveDocument')}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
