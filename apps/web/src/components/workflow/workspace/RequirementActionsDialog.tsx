'use client';

import { AccessLoading } from '@/components/access/AccessLoading';
import { localizeNotice } from '@/i18n/notice';
import { useI18n } from '@/i18n/provider';
import type { WorkflowDocument, WorkflowSnapshot } from '@/lib/api/workflow';
import { Modal } from '../../Modal';
import { useRecordLabels } from './use-record-labels';
import {
  type OpenModal,
  type PermissionCheck,
  type RequirementContext,
  docVersion,
  requirementDocument,
} from './workspace-model';

/** Everything staff can do with one visit requirement: review, view, replace, request or waive. */
export function RequirementActionsDialog({
  context,
  snapshot,
  preview,
  loading,
  error,
  secureFileUrl,
  busy,
  can,
  onClose,
  onOpenModal,
  onViewDocument,
  onOpenHistory,
  onOpenPatientTab,
}: {
  context: RequirementContext;
  snapshot: WorkflowSnapshot;
  preview?: boolean;
  loading: boolean;
  error: string;
  secureFileUrl: string;
  busy: boolean;
  can: PermissionCheck;
  onClose: () => void;
  onOpenModal: (modal: OpenModal) => void;
  onViewDocument: (document: WorkflowDocument) => void;
  onOpenHistory: (documentId: string) => void;
  onOpenPatientTab: (patientId: string, tab: string) => void;
}) {
  const { t } = useI18n();
  const { pretty, patientName } = useRecordLabels();
  const { appointment, requirement } = context;
  const target = requirementDocument(context, snapshot.documents, preview);
  const file =
    target.document && target.versionId ? docVersion(target.document, target.versionId) : undefined;
  const isActive =
    !['cancelled', 'completed', 'no_show'].includes(appointment.status) &&
    !['retired', 'superseded'].includes(requirement.lifecycleState ?? '');
  const isWaived =
    requirement.progressState === 'waived' || requirement.lifecycleState === 'waived';
  const canReview =
    isActive &&
    !isWaived &&
    can('documentsRead') &&
    can('document.review') &&
    file?.status === 'available' &&
    target.document?.currentVersionId === file.id &&
    !target.document?.archivedAt;
  const existingRequest = snapshot.requests.find(
    (request) =>
      request.patientId === appointment.patientId &&
      ['open', 'partially_completed'].includes(request.state ?? request.status) &&
      request.items?.some((item) => item.requirementId === requirement.id),
  );
  return (
    <Modal
      title={
        requirement.labelSnapshot ?? requirement.label ?? t('workflow.text.visitDocumentLabel')
      }
      description={`${patientName(snapshot.patients.find((person) => person.id === appointment.patientId))} · ${pretty(requirement.progressState ?? requirement.state)}`}
      busy={busy}
      onClose={() => !busy && onClose()}
    >
      <div className="wf-modal-content">
        {error && (
          <div className="wf-notice wf-error" role="alert">
            {localizeNotice(t, error)}
          </div>
        )}
        {loading && (
          <AccessLoading label={t('workflow.text.checkingTheLatestDocumentVersion')} panel />
        )}
        {secureFileUrl && (
          <a className="wf-button wf-primary" href={secureFileUrl} target="_blank" rel="noreferrer">
            {t('workflow.text.openSecureFile')}
          </a>
        )}
        <div className="wf-action-menu">
          {canReview && (
            <button
              className="wf-action-option"
              disabled={busy || loading}
              onClick={() =>
                onOpenModal({
                  kind: 'review',
                  document: target.document!,
                  versionId: file.id,
                  appointment,
                  requirement,
                })
              }
            >
              <strong>{t('workflow.text.reviewReceivedDocument')}</strong>
              <span>
                {t('workflow.text.acceptThisVersionOrMarkItAsNeedingAReplacementForThisVisit')}
              </span>
            </button>
          )}
          {can('documentsRead') &&
            target.document &&
            file?.status === 'available' &&
            !target.document.archivedAt && (
              <button
                className="wf-action-option"
                disabled={busy || loading}
                onClick={() =>
                  onViewDocument({
                    ...target.document!,
                    candidateVersion: file,
                  })
                }
              >
                <strong>
                  {requirement.progressState === 'satisfied'
                    ? t('workflow.text.viewAcceptedEvidence')
                    : t('workflow.text.viewReceivedDocument')}
                </strong>
                <span>{t('workflow.text.prepareASecureViewOfTheExactLinkedFile')}</span>
              </button>
            )}
          {can('documentsRead') &&
            target.document &&
            (!canReview || target.document.candidateVersionId) && (
              <button
                className="wf-action-option"
                disabled={busy || loading}
                onClick={() => {
                  onOpenHistory(target.document!.id);
                }}
              >
                <strong>{t('workflow.text.openVersionHistory')}</strong>
                <span>
                  {t('workflow.text.inspectProcessingReviewsAndAnyVersionThatNeedsToBeMadeCurrent')}
                </span>
              </button>
            )}
          {can('documentsRead') && !target.document && !loading && (
            <button
              className="wf-action-option"
              disabled={busy}
              onClick={() => {
                onOpenPatientTab(appointment.patientId, 'Documents');
              }}
            >
              <strong>{t('workflow.text.openPatientDocuments')}</strong>
              <span>{t('workflow.text.findAndReviewTheDocumentThatBelongsToThisPatient')}</span>
            </button>
          )}
          {isActive && !isWaived && can('document.upload') && (
            <button
              className="wf-action-option"
              disabled={busy || loading}
              onClick={() =>
                onOpenModal({
                  kind: 'upload',
                  patientId: appointment.patientId,
                  appointment,
                  requirement,
                  document: target.document?.archivedAt ? undefined : target.document,
                })
              }
            >
              <strong>
                {target.document && !target.document.archivedAt
                  ? t('workflow.text.uploadAReplacement')
                  : t('workflow.text.uploadADocument')}
              </strong>
              <span>
                {t('workflow.text.addAFileForThisRequirementSafetyChecksAndReviewRemainRequired')}
              </span>
            </button>
          )}
          {isActive && !isWaived && can('request.send') && (
            <button
              className="wf-action-option"
              disabled={busy}
              onClick={() => {
                if (existingRequest) {
                  onOpenPatientTab(appointment.patientId, 'Requests');
                } else {
                  onOpenModal({
                    kind: 'request',
                    patientId: appointment.patientId,
                    appointment,
                    requirement,
                  });
                }
              }}
            >
              <strong>
                {existingRequest
                  ? t('workflow.text.viewOpenPatientRequest')
                  : t('workflow.text.requestFromPatient')}
              </strong>
              <span>
                {existingRequest
                  ? t('workflow.text.checkDeliveryRemindThePatientOrManageTheExistingRequest')
                  : t('workflow.text.askThePatientToProvideThisVisitDocumentThroughASecureRequest')}
              </span>
            </button>
          )}
          {isActive &&
            !isWaived &&
            can('documentsRead') &&
            can('document.review') &&
            requirement.progressState !== 'satisfied' && (
              <button
                className="wf-action-option"
                disabled={busy}
                onClick={() =>
                  onOpenModal({
                    kind: 'evidence',
                    patientId: appointment.patientId,
                    appointment,
                    requirement,
                  })
                }
              >
                <strong>{t('workflow.text.useAnExistingDocument')}</strong>
                <span>{t('workflow.text.selectEligibleEvidenceAlreadyStoredForThisPatient')}</span>
              </button>
            )}
          {isActive && can('requirement.waive', requirement) && (
            <button
              className="wf-action-option wf-action-exception"
              disabled={busy}
              onClick={() =>
                onOpenModal({
                  kind: isWaived ? 'revoke' : 'waiver',
                  appointment,
                  requirement,
                })
              }
            >
              <strong>
                {isWaived ? t('workflow.text.revokeWaiver') : t('workflow.text.waiveRequirement')}
              </strong>
              <span>
                {isWaived
                  ? t('workflow.text.requireThisDocumentAgainAndRecordTheReason')
                  : t('workflow.text.recordAReasonThisVisitCanProceedWithoutTheRequiredDocument')}
              </span>
            </button>
          )}
        </div>
        <footer className="wf-dialog-footer">
          <button className="wf-button" type="button" disabled={busy} onClick={onClose}>
            {t('workflow.text.close')}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
