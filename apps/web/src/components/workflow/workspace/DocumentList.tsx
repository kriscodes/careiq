'use client';

import { useI18n } from '@/i18n/provider';
import type { WorkflowDocument, WorkflowPatient } from '@/lib/api/workflow';
import { Badge, Empty } from './WorkspaceParts';
import { useRecordLabels } from './use-record-labels';
import { docVersion, documentState } from './workspace-model';

export function DocumentList({
  documents,
  patients,
  onOpen,
}: {
  documents: WorkflowDocument[];
  patients: WorkflowPatient[];
  onOpen: (documentId: string) => void;
}) {
  const { t } = useI18n();
  const { pretty, patientName } = useRecordLabels();
  return documents.length ? (
    <div className="wf-records">
      {documents.map((doc) => (
        <div className="wf-document-row" key={doc.id}>
          <button className="wf-record-main" onClick={() => onOpen(doc.id)}>
            <span className="wf-file-icon" aria-hidden="true">
              ▤
            </span>
            <span>
              <strong>{doc.title ?? doc.name ?? t('workflow.text.document')}</strong>
              <small>
                {patientName(patients.find((p) => p.id === doc.patientId))} ·{' '}
                {docVersion(doc)?.originalFilename ??
                  docVersion(doc)?.fileName ??
                  t('workflow.text.preparedDocument')}
              </small>
            </span>
          </button>
          <Badge
            tone={
              documentState(doc) === 'rejected'
                ? 'attention'
                : documentState(doc) === 'accepted'
                  ? 'success'
                  : 'neutral'
            }
          >
            {pretty(documentState(doc))}
          </Badge>
          <button className="wf-link" onClick={() => onOpen(doc.id)}>
            {t('workflow.text.open')}
            <span aria-hidden="true">↗</span>
          </button>
        </div>
      ))}
    </div>
  ) : (
    <Empty title={t('workflow.text.aClearDocumentTray')}>
      {t('workflow.text.documentsWillAppearHereWhenTheyReUploadedOrPrepared')}
    </Empty>
  );
}
