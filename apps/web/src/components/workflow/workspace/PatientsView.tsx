'use client';

import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import type { WorkflowPatient } from '@/lib/api/workflow';
import { Empty } from './WorkspaceParts';
import { useRecordLabels } from './use-record-labels';

/** Patient search, with either the matching patients or the selected patient's profile below it. */
export function PatientsView({
  patients,
  search,
  profile,
  onSearch,
  onSelect,
  onShowAll,
  more,
}: {
  patients: WorkflowPatient[];
  search: string;
  profile: ReactNode;
  onSearch: (value: string) => void;
  onSelect: (patientId: string) => void;
  onShowAll: () => void;
  more: ReactNode;
}) {
  const { t } = useI18n();
  const { patientName } = useRecordLabels();
  const matchingPatients = patients.filter((p) =>
    `${patientName(p)} ${p.email ?? ''} ${p.phone ?? ''}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  return (
    <>
      <div className="wf-toolbar">
        <label className="wf-search">
          {t('workflow.text.findAPatient')}
          <input
            type="search"
            placeholder={t('workflow.text.searchPatientsByNameEmailOrPhone')}
            value={search}
            onChange={(e) => onSearch(e.target.value)}
          />
        </label>
        {profile && (
          <button className="wf-link" onClick={onShowAll}>
            {t('workflow.text.allPatients')}
          </button>
        )}
      </div>
      {profile ? (
        profile
      ) : (
        <div className="wf-records">
          {matchingPatients.length ? (
            matchingPatients.map((person) => (
              <button
                className="wf-patient-row"
                key={person.id}
                onClick={() => onSelect(person.id)}
              >
                <span className="wf-avatar">
                  {person.firstName[0]}
                  {person.lastName[0]}
                </span>
                <span>
                  <strong>{patientName(person)}</strong>
                  <small>
                    {person.email ?? person.phone ?? t('workflow.text.noContactDetails')}
                  </small>
                </span>
                <span className="wf-muted">{t('workflow.text.viewProfile')}</span>
              </button>
            ))
          ) : (
            <Empty title={t('workflow.text.noPatientsFound')}>
              {t('workflow.text.tryAnotherSearchOrCreateANewPatient')}
            </Empty>
          )}
          {more}
        </div>
      )}
    </>
  );
}
