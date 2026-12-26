'use client';

import { AccessLoading } from '@/components/access/AccessLoading';
import { useI18n } from '@/i18n/provider';
import { TaskChooseOrganization, TaskResetPassword, TaskSetupMFA, useSession } from '@clerk/nextjs';
import { useEffect, useState } from 'react';
import { clearAuthDestination, readAuthDestination } from '@/lib/auth-intent';
import { SignOutButton } from './SignOutButton';
import { AccessError, AccessHeading, AccessShell, AccessStatus } from './AccessShell';
import { NoPractice } from './NoPractice';

export function SessionTasks({ returnTo }: { returnTo?: string }) {
  const { t } = useI18n();
  const { isLoaded, session } = useSession();
  const [destination, setDestination] = useState<string | null>(null);
  useEffect(() => {
    const restored = readAuthDestination(returnTo);
    queueMicrotask(() => setDestination(restored));
  }, [returnTo]);
  useEffect(() => {
    if (!isLoaded || !destination) {
      return;
    }
    if (!session) {
      window.location.replace(`/sign-in?returnTo=${encodeURIComponent(destination)}`);
    } else if (!session.currentTask) {
      clearAuthDestination();
      window.location.replace(destination);
    }
  }, [isLoaded, session, destination]);
  const task = session?.currentTask?.key;
  if (
    task === 'choose-organization' &&
    destination &&
    session?.user?.organizationMemberships.length === 0 &&
    !destination.startsWith('/patient-paperwork')
  ) {
    return <OrganizationEntry key={session.id} user={session.user} destination={destination} />;
  }
  return (
    <AccessShell centered>
      <AccessHeading title={t('access.copy.one_more_step')}>
        {t('access.copy.complete_the_required_step_for_your_account')}
      </AccessHeading>
      {destination && task === 'reset-password' ? (
        <TaskResetPassword redirectUrlComplete={destination} />
      ) : destination && task === 'setup-mfa' ? (
        <TaskSetupMFA redirectUrlComplete={destination} />
      ) : destination && task === 'choose-organization' ? (
        <TaskChooseOrganization redirectUrlComplete={destination} />
      ) : (
        <AccessLoading label={t('access.copy.checking_your_account')} panel />
      )}
      <SignOutButton redirectUrl={`/sign-in?returnTo=${encodeURIComponent(destination || '/')}`}>
        {t('access.copy.use_another_account')}
      </SignOutButton>
    </AccessShell>
  );
}

// A required Clerk task can appear before CareIQ has an active session.
// Only Clerk can resolve it. Never call the practice API from this screen.
function OrganizationEntry({
  user,
  destination,
}: {
  user: NonNullable<NonNullable<ReturnType<typeof useSession>['session']>['user']>;
  destination: string;
}) {
  const { t } = useI18n();
  const [step, setStep] = useState<'entry' | 'checking' | 'empty' | 'error' | 'provider'>('entry');
  const redirectUrl = '/sign-in?returnTo=' + encodeURIComponent(destination);

  async function viewInvitations() {
    setStep('checking');
    try {
      const invitations = await user.getOrganizationInvitations({ status: 'pending', pageSize: 1 });
      setStep(invitations.data.length ? 'provider' : 'empty');
    } catch {
      setStep('error');
    }
  }

  if (step === 'provider') {
    return (
      <AccessShell centered auth="staff">
        <button type="button" className="cq-a-link cq-a-back" onClick={() => setStep('entry')}>
          ← {t('access.copy.back')}
        </button>
        <TaskChooseOrganization redirectUrlComplete={destination} />
      </AccessShell>
    );
  }
  return (
    <NoPractice
      email={user.primaryEmailAddress?.emailAddress}
      redirectUrl={redirectUrl}
      checking={step === 'checking'}
      onInvitations={() => void viewInvitations()}
      onCreate={() => setStep('provider')}
    >
      <AccessStatus>{step === 'empty' && t('access.auth.noInvites')}</AccessStatus>
      <AccessError>
        {step === 'error' && t('access.copy.we_couldn_t_check_invitations_try_again')}
      </AccessError>
    </NoPractice>
  );
}
