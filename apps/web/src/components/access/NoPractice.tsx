'use client';

import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/provider';
import { AccessHeading, AccessShell } from './AccessShell';
import { SignOutButton } from './SignOutButton';

export function NoPractice({
  email,
  redirectUrl,
  onInvitations,
  onCreate,
  checking = false,
  children,
}: {
  email?: string;
  redirectUrl?: string;
  onInvitations: () => void;
  onCreate: () => void;
  checking?: boolean;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <AccessShell centered auth="staff">
      <AccessHeading title={t('access.auth.noPractice')}>
        {t('access.auth.noPracticeGuide')}
      </AccessHeading>
      {email && (
        <div className="cq-a-note cq-a-identity">
          {t('access.auth.signedInAs')}
          <strong>{email}</strong>
        </div>
      )}
      <div className="cq-a-actions cq-a-account-options">
        <SignOutButton className="cq-a-primary" redirectUrl={redirectUrl}>
          {t('access.auth.switchAccount')}
        </SignOutButton>
        <button type="button" className="cq-a-link" disabled={checking} onClick={onInvitations}>
          {t(checking ? 'access.copy.checking_invitations' : 'access.auth.invitations')}
        </button>
        <button type="button" className="cq-a-link" disabled={checking} onClick={onCreate}>
          {t('access.auth.newPractice')}
        </button>
        {children}
      </div>
    </AccessShell>
  );
}
