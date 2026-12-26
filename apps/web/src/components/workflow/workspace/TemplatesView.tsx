'use client';

import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import type { WorkflowAdapter, WorkflowSnapshot } from '@/lib/api/workflow';
import { WorkflowSetup } from '../WorkflowSetup';
import { Badge, Empty } from './WorkspaceParts';
import type { PermissionCheck } from './workspace-model';

export function TemplatesView({
  snapshot,
  adapter,
  can,
  onChanged,
  onNewTemplate,
  onOpenStudio,
  onOpenTemplate,
  moreButton,
}: {
  snapshot: WorkflowSnapshot;
  adapter: WorkflowAdapter;
  can: PermissionCheck;
  onChanged: () => void;
  onNewTemplate: () => void;
  onOpenStudio: () => void;
  onOpenTemplate: (templateId: string) => void;
  moreButton: (collection: string) => ReactNode;
}) {
  const { t } = useI18n();
  return (
    <>
      {can('configuration.manage') && (
        <WorkflowSetup snapshot={snapshot} adapter={adapter} onChanged={onChanged} />
      )}
      <div className="wf-actions">
        {moreButton('providers')}
        {moreButton('visitTypes')}
        {moreButton('documentTypes')}
      </div>
      <div className="wf-section-head">
        <h2>{t('workflow.text.practiceTemplates')}</h2>
        {can('configuration.manage') && (
          <div className="wf-actions">
            <button className="wf-button" onClick={onNewTemplate}>
              {t('workflow.text.newTemplate')}
            </button>
            <button className="wf-button wf-primary" onClick={onOpenStudio}>
              ＋ {t('workflow.studio.new')}
            </button>
          </div>
        )}
      </div>
      {snapshot.templates.length ? (
        <div className="wf-template-grid">
          {snapshot.templates.map((template) => (
            <button
              key={template.id}
              className="wf-template-card"
              onClick={() => onOpenTemplate(template.id)}
            >
              <span aria-hidden="true">▧</span>
              <Badge tone={template.publishedVersionId ? 'success' : 'neutral'}>
                {template.publishedVersionId
                  ? t('workflow.text.published')
                  : t('workflow.text.draft')}
              </Badge>
              <h3>{template.name ?? template.title}</h3>
              <p>
                {snapshot.documentTypes.find((d) => d.id === template.documentTypeId)?.name ??
                  t('workflow.text.documentTemplate')}
              </p>
              <span className="wf-link">{t('workflow.text.openTemplate')}</span>
            </button>
          ))}
        </div>
      ) : (
        <Empty title={t('workflow.text.buildAFamiliarWelcome')}>
          {t('workflow.text.createATemplateForDocumentsYourPracticeUsesRegularly')}
        </Empty>
      )}
      {moreButton('templates')}
    </>
  );
}
