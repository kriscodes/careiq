'use client';

import { AccessLoading } from '@/components/access/AccessLoading';

import { I18nProvider, useI18n } from '@/i18n/provider';
import Link from 'next/link';
import {
  ClerkFailed,
  ClerkLoaded,
  ClerkLoading,
  SignIn,
  SignUp,
  useAuth,
  useSignIn,
  useSignUp,
} from '@clerk/nextjs';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  safeDestination,
  signInStep,
  signInVerificationMethod,
  verificationCodePrepared,
  type AuthStep,
  type VerificationMethod,
} from '@/lib/access-flow';
import {
  invitationContinuationUrl,
  rememberAuthDestination,
  sessionTaskDestination,
} from '@/lib/auth-intent';
import { AccessActionError, authErrorMessage, isUnknownAccountError } from '@/lib/auth-errors';
import {
  AUTH_PROVIDERS,
  authProviderRedirects,
  configuredAuthProviders,
  type AuthProvider,
} from '@/lib/auth-providers';
import { SignOutButton } from './SignOutButton';
import {
  AccessError,
  AccessField,
  AccessHeading,
  AccessPassword,
  AccessShell,
  AccessStatus,
} from './AccessShell';

type Mode = AuthStep | 'resetdone';
type MFA = VerificationMethod;
type Result = { error: unknown | null };

function check(result: Result) {
  if (result.error) {
    throw result.error;
  }
}

// One same-tab Next.js navigation only. Keep the email out of URLs and storage.
// Never carry passwords or codes across forms.
let nextEmail: { address: string; destination: string; mode: 'signin' | 'signup' } | undefined;
function passEmail(address: string, destination: string, mode: 'signin' | 'signup') {
  const draft = { address, destination, mode };
  nextEmail = draft;
  window.setTimeout(() => {
    if (nextEmail === draft) {
      nextEmail = undefined;
    }
  }, 15_000);
}

type AuthScreenProps = {
  initialMode?: 'signin' | 'signup' | 'forgot';
  returnTo?: string;
  invitation?: boolean;
  invitationComplete?: boolean;
  expired?: boolean;
};

function AuthLoading({ failed = false, patient }: { failed?: boolean; patient: boolean }) {
  const { t } = useI18n();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (failed) {
      return;
    }
    const timer = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(timer);
  }, [failed]);
  const retryable = failed || slow;
  return (
    <AccessShell centered auth={patient ? 'patient' : 'staff'}>
      {retryable ? (
        <>
          <AccessHeading title={t('access.auth.unavailableTitle')} />
          <p role="alert">{t('access.auth.unavailableHelp')}</p>
        </>
      ) : (
        <AccessLoading label={t('access.copy.opening_careiq')} panel />
      )}
      {retryable && (
        <button className="cq-a-primary" type="button" onClick={() => window.location.reload()}>
          {t('access.copy.try_again')}
        </button>
      )}
    </AccessShell>
  );
}

export function AuthScreen(props: AuthScreenProps) {
  const patient = safeDestination(props.returnTo).startsWith('/patient-paperwork');

  // Server auth state can be loaded before the browser SDK. Mounting its form early
  // captures unloaded resource proxies, whose status cannot advance after a request.
  const screen = (
    <>
      <ClerkLoading>
        <AuthLoading patient={patient} />
      </ClerkLoading>
      <ClerkFailed>
        <AuthLoading patient={patient} failed />
      </ClerkFailed>
      <ClerkLoaded>
        <LoadedAuthScreen {...props} patient={patient} />
      </ClerkLoaded>
    </>
  );
  return patient ? <I18nProvider scope="patient">{screen}</I18nProvider> : screen;
}

function LoadedAuthScreen({
  patient,
  initialMode = 'signin',
  returnTo,
  invitation = false,
  invitationComplete = false,
  expired = false,
}: AuthScreenProps & { patient: boolean }) {
  const { t, formatNumber } = useI18n();
  const { isLoaded, isSignedIn } = useAuth();
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const [mode, setMode] = useState<Mode>(invitation ? 'provider' : initialMode);
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [mfa, setMfa] = useState<MFA>('totp');
  const [mfaPrepared, setMfaPrepared] = useState(false);
  const locked = useRef(false);
  const restored = useRef(false);
  const alive = useRef(true);
  const destination = safeDestination(returnTo || (invitation ? '/join?accepted=1' : '/'));
  const signupFlow = initialMode === 'signup';
  const providers = configuredAuthProviders(process.env.NEXT_PUBLIC_CAREIQ_AUTH_PROVIDERS);

  useEffect(() => {
    if (mode === 'provider') {
      rememberAuthDestination(destination);
    }
  }, [mode, destination]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!cooldown) {
      return;
    }
    const timer = setTimeout(() => setCooldown((value) => Math.max(0, value - 1)), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  useEffect(() => {
    if (isLoaded && isSignedIn && !expired && (!invitation || invitationComplete)) {
      window.location.replace(destination);
    }
  }, [isLoaded, isSignedIn, destination, expired, invitation, invitationComplete]);

  useEffect(() => {
    if (!isLoaded || isSignedIn || invitation || restored.current) {
      return;
    }
    restored.current = true;
    // Restore only the provider attempt. Credentials and codes are never persisted by CareIQ.
    void Promise.resolve().then(() => {
      if (!alive.current) {
        return;
      }
      // The fragment is available only in the browser. Clerk must own its OAuth callback,
      // including a cold return before its sign-in/sign-up resource status has advanced.
      if (/^#\/sso-callback(?:\?|$)/.test(window.location.hash)) {
        setMode('provider');
        return;
      }
      const draft = nextEmail;
      nextEmail = undefined;
      if (!expired && draft?.mode === initialMode && draft.destination === destination) {
        setEmail(draft.address);
      }
      if (signupFlow && signUp.id && signUp.status !== 'complete') {
        setEmail(signUp.emailAddress || '');
        setMode(signUp.unverifiedFields.includes('email_address') ? 'verify' : 'provider');
      } else if (!signupFlow && signIn.id && signIn.status !== 'needs_identifier') {
        setEmail(signIn.identifier || '');
        if (signIn.status === 'needs_new_password') {
          setMode('reset');
        } else if (
          signIn.firstFactorVerification.strategy === 'reset_password_email_code' &&
          signIn.status === 'needs_first_factor'
        ) {
          setMode('resetcode');
        } else if (
          ['needs_client_trust', 'needs_second_factor'].includes(signIn.status) &&
          signInStep(signIn.status, signIn.supportedSecondFactors) === 'mfa'
        ) {
          const chosen = signInVerificationMethod(
            signIn.supportedSecondFactors,
            signIn.secondFactorVerification.strategy,
          )!;
          setMfa(chosen);
          setMfaPrepared(verificationCodePrepared(chosen, signIn.secondFactorVerification));
          setMode(chosen === 'backup_code' ? 'recovery' : 'mfa');
        } else if (
          ['needs_second_factor', 'needs_client_trust', 'needs_protect_check', 'complete'].includes(
            signIn.status,
          )
        ) {
          setMode('provider');
        }
      }
    });
  }, [
    isLoaded,
    isSignedIn,
    invitation,
    signupFlow,
    signIn,
    signUp,
    initialMode,
    destination,
    expired,
  ]);

  const switchMode = (next: Mode) => {
    setError('');
    setMessage('');
    setMode(next);
  };
  const recoveryAlternative = signInVerificationMethod(
    signIn.supportedSecondFactors.filter((factor) => factor.strategy !== 'backup_code'),
  );
  function goBack() {
    if (mode === 'recovery' && recoveryAlternative) {
      setMfa(recoveryAlternative);
      setMfaPrepared(
        verificationCodePrepared(recoveryAlternative, signIn.secondFactorVerification),
      );
      switchMode('mfa');
    } else if (mode === 'verify') {
      void run(async () => {
        check(await signUp.reset());
        switchMode('signup');
      });
    } else if (mode === 'resetcode') {
      switchMode('forgot');
    } else {
      switchMode(initialMode);
    }
  }
  async function run(action: () => Promise<void>) {
    if (locked.current || !isLoaded) {
      return;
    }
    locked.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await action();
    } catch (cause) {
      if (alive.current) {
        setError(authErrorMessage(cause, t));
      }
    } finally {
      locked.current = false;
      if (alive.current) {
        setBusy(false);
      }
    }
  }
  async function finish(source: 'signin' | 'signup') {
    check(
      await (source === 'signin' ? signIn : signUp).finalize({
        navigate: ({ session, decorateUrl }) => {
          window.location.assign(
            decorateUrl(session.currentTask ? sessionTaskDestination(destination) : destination),
          );
        },
      }),
    );
  }
  async function advanceSignIn() {
    const next = signInStep(signIn.status, signIn.supportedSecondFactors);
    if (next === 'complete') {
      return finish('signin');
    }
    if (next === 'mfa') {
      const chosen = signInVerificationMethod(
        signIn.supportedSecondFactors,
        signIn.secondFactorVerification.strategy,
      )!;
      setMfa(chosen);
      setMfaPrepared(verificationCodePrepared(chosen, signIn.secondFactorVerification));
      if (alive.current) {
        switchMode(chosen === 'backup_code' ? 'recovery' : 'mfa');
      }
      // New-device trust is an explicit continuation. Reloading never sends a code.
      if (signIn.status === 'needs_client_trust') {
        return;
      }
      if (chosen === 'phone_code') {
        check(await signIn.mfa.sendPhoneCode());
      }
      if (chosen === 'email_code') {
        check(await signIn.mfa.sendEmailCode());
      }
      setMfaPrepared(true);
      return;
    }
    if (alive.current) {
      switchMode(next);
    }
  }
  async function advanceSignUp() {
    if (signUp.status === 'complete') {
      return finish('signup');
    }
    if (signUp.unverifiedFields.includes('email_address')) {
      check(await signUp.verifications.sendEmailCode());
      if (alive.current) {
        setCooldown(30);
        switchMode('verify');
      }
    } else if (alive.current) {
      switchMode('provider');
    }
  }
  async function chooseMFA(strategy: MFA) {
    if (!signIn.supportedSecondFactors.some((factor) => factor.strategy === strategy)) {
      return;
    }
    await run(async () => {
      setMfa(strategy);
      setMfaPrepared(
        (strategy === mfa && mfaPrepared) || !['phone_code', 'email_code'].includes(strategy),
      );
      switchMode(strategy === 'backup_code' ? 'recovery' : 'mfa');
      if (strategy === 'phone_code') {
        check(await signIn.mfa.sendPhoneCode());
      }
      if (strategy === 'email_code') {
        check(await signIn.mfa.sendEmailCode());
      }
      setMfaPrepared(true);
      if (['phone_code', 'email_code'].includes(strategy)) {
        setCooldown(30);
      }
    });
  }
  async function chooseProvider(provider: AuthProvider) {
    if (invitation || !providers.includes(provider) || !['signin', 'signup'].includes(mode)) {
      return;
    }
    await run(async () => {
      rememberAuthDestination(destination);
      const params = {
        strategy: AUTH_PROVIDERS[provider].strategy,
        ...authProviderRedirects(signupFlow ? 'signup' : 'signin', destination),
      };
      check(await (signupFlow ? signUp.sso(params) : signIn.sso(params)));
    });
  }
  async function resend() {
    if (cooldown) {
      return;
    }
    await run(async () => {
      if (mode === 'verify') {
        check(await signUp.verifications.sendEmailCode());
      } else if (mode === 'resetcode') {
        // Keep account-existence feedback generic for password recovery.
        const result = await signIn.resetPasswordEmailCode.sendCode();
        if (result.error && !isUnknownAccountError(result.error)) {
          throw result.error;
        }
      } else if (mode === 'firstcode') {
        check(await signIn.emailCode.sendCode());
      } else if (mfa === 'email_code') {
        check(await signIn.mfa.sendEmailCode());
      } else if (mfa === 'phone_code') {
        check(await signIn.mfa.sendPhoneCode());
      }
      setCooldown(30);
      setMessage(
        mode === 'resetcode'
          ? t('access.copy.if_an_account_exists_a_new_code_will_arrive_shortly')
          : t('access.copy.a_new_code_was_sent'),
      );
    });
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    await run(async () => {
      if (mode === 'signin') {
        const identifier = String(fields.get('email')).trim();
        setEmail(identifier);
        check(
          await signIn.password({
            emailAddress: identifier,
            password: String(fields.get('password')),
          }),
        );
        await advanceSignIn();
      } else if (mode === 'signup') {
        const address = String(fields.get('email')).trim();
        setEmail(address);
        check(
          await signUp.password({
            emailAddress: address,
            password: String(fields.get('password')),
          }),
        );
        await advanceSignUp();
      } else if (mode === 'verify') {
        check(await signUp.verifications.verifyEmailCode({ code: String(fields.get('code')) }));
        await advanceSignUp();
      } else if (mode === 'forgot') {
        const identifier = String(fields.get('email')).trim();
        setEmail(identifier);
        const result = await signIn.create({ identifier });
        if (result.error && !isUnknownAccountError(result.error)) {
          throw result.error;
        }
        if (!result.error) {
          const sent = await signIn.resetPasswordEmailCode.sendCode();
          if (sent.error && !isUnknownAccountError(sent.error)) {
            throw sent.error;
          }
        }
        setCooldown(30);
        switchMode('resetcode');
      } else if (mode === 'resetcode') {
        const result = await signIn.resetPasswordEmailCode.verifyCode({
          code: String(fields.get('code')),
        });
        if (result.error) {
          throw new AccessActionError(
            t('access.copy.we_couldn_t_verify_that_code_request_a_new_one_and_try_again'),
          );
        }
        if (signIn.status === 'needs_new_password') {
          switchMode('reset');
        } else {
          await advanceSignIn();
        }
      } else if (mode === 'reset') {
        if (fields.get('newpassword') !== fields.get('confirm')) {
          throw new AccessActionError(t('access.copy.the_passwords_don_t_match_try_again'));
        }
        check(
          await signIn.resetPasswordEmailCode.submitPassword({
            password: String(fields.get('newpassword')),
            signOutOfOtherSessions: true,
          }),
        );
        if (signIn.status === 'complete') {
          switchMode('resetdone');
        } else {
          await advanceSignIn();
        }
      } else if (mode === 'mfa' || mode === 'recovery') {
        const code = String(fields.get('code'));
        check(
          await (mode === 'recovery'
            ? signIn.mfa.verifyBackupCode({ code })
            : mfa === 'totp'
              ? signIn.mfa.verifyTOTP({ code })
              : mfa === 'phone_code'
                ? signIn.mfa.verifyPhoneCode({ code })
                : signIn.mfa.verifyEmailCode({ code })),
        );
        await advanceSignIn();
      } else if (mode === 'firstcode') {
        check(await signIn.emailCode.verifyCode({ code: String(fields.get('code')) }));
        await advanceSignIn();
      }
    });
  }

  const needsCode = mode === 'mfa' && ['phone_code', 'email_code'].includes(mfa) && !mfaPrepared;
  const titles: Record<Mode, [string, string]> = {
    signin: [
      expired
        ? t('access.copy.sign_in_again')
        : t(patient ? 'access.auth.patientTitle' : 'access.auth.signInTitle'),
      expired
        ? t('access.copy.your_session_has_expired_sign_in_to_continue')
        : t(patient ? 'access.auth.patientGuide' : 'access.auth.signInGuide'),
    ],
    signup: [
      t('access.auth.signUpTitle'),
      t(patient ? 'access.auth.patientGuide' : 'access.auth.signUpGuide'),
    ],
    verify: [
      t('access.copy.check_your_email'),
      t('access.auth.sentVerification', {
        email: email || signUp.emailAddress || t('access.copy.your_email'),
      }),
    ],
    forgot: [
      t('access.auth.passwordResetTitle'),
      t('access.copy.enter_your_email_and_we_ll_send_a_password_reset_code'),
    ],
    resetcode: [t('access.copy.check_your_email'), t('access.auth.sentReset', { email })],
    reset: [
      t('access.auth.freshStart'),
      t('access.copy.use_a_password_you_haven_t_used_for_this_account'),
    ],
    resetdone: [
      t('access.copy.password_updated'),
      t('access.copy.your_other_sessions_have_been_signed_out_continue_to_careiq'),
    ],
    mfa: [
      t(needsCode ? 'access.auth.verifySignIn' : 'access.copy.one_more_step'),
      needsCode
        ? t(
            mfa === 'phone_code'
              ? 'access.auth.sendPhoneVerification'
              : 'access.auth.sendEmailVerification',
          )
        : mfa === 'totp'
          ? t('access.copy.enter_the_code_from_your_authenticator_app')
          : mfa === 'phone_code'
            ? t('access.copy.enter_the_code_sent_to_your_phone')
            : t('access.copy.enter_the_code_sent_to_your_email'),
    ],
    recovery: [
      t('access.copy.use_a_recovery_code'),
      t('access.copy.enter_one_of_the_recovery_codes_you_saved_when_setting_up_two_step_verific'),
    ],
    firstcode: [
      t('access.copy.check_your_email'),
      t('access.copy.enter_the_verification_code_sent_to_your_email'),
    ],
    provider: [
      invitation ? t('access.copy.join_your_team') : t('access.copy.continue_to_your_account'),
      invitation
        ? t('access.copy.use_the_email_address_that_received_your_practice_invitation')
        : t('access.copy.complete_the_remaining_steps_for_your_account'),
    ],
  };
  // Only this form’s deliberate actions lock its controls. Passive SDK refreshes
  // (including the inactive sign-up flow) must not interrupt typing or hover.
  const loading = busy;
  if (isLoaded && isSignedIn && invitation && !invitationComplete) {
    return (
      <AccessShell centered auth={patient ? 'patient' : 'staff'}>
        <AccessHeading title={t('access.copy.join_your_team')} mark="users">
          {t('access.copy.continue_with_the_email_address_that_received_this_invitation')}
        </AccessHeading>
        <div className="cq-a-note">
          {t('access.copy.you_re_already_signed_in_sign_out_to_continue_with_your_invited_account')}
        </div>
        <div className="cq-a-actions">
          <SignOutButton
            className="cq-a-primary"
            redirectUrl={() => invitationContinuationUrl(window.location.href)}
          >
            {t('access.copy.use_the_invited_account')}
          </SignOutButton>
          <Link className="cq-a-link" href="/">
            {t('access.copy.back_to_my_practices')}
          </Link>
        </div>
      </AccessShell>
    );
  }
  if (isLoaded && isSignedIn && expired) {
    return (
      <AccessShell centered auth={patient ? 'patient' : 'staff'}>
        <AccessHeading title={t('access.copy.sign_in_again')}>
          {t('access.copy.your_session_needs_to_be_refreshed_before_you_can_reopen_careiq')}
        </AccessHeading>
        <SignOutButton className="cq-a-primary" redirectUrl="/sign-in?reason=expired">
          {t('access.copy.sign_in_again')}
        </SignOutButton>
      </AccessShell>
    );
  }
  if (!isLoaded || isSignedIn) {
    return (
      <AccessShell centered auth={patient ? 'patient' : 'staff'}>
        <AccessLoading label={t('access.copy.opening_careiq')} panel />
      </AccessShell>
    );
  }
  return (
    <AccessShell centered auth={patient ? 'patient' : 'staff'}>
      {!['signin', 'signup', 'provider'].includes(mode) && (
        <button className="cq-a-link cq-a-back" type="button" disabled={loading} onClick={goBack}>
          ←{' '}
          {mode === 'recovery' && recoveryAlternative
            ? t('access.copy.back_to_verification')
            : mode === 'verify' || mode === 'resetcode'
              ? t('access.copy.use_a_different_email')
              : t('access.copy.back')}
        </button>
      )}
      <AccessHeading
        title={titles[mode][0]}
        mark={
          mode === 'verify' || mode === 'resetcode'
            ? 'mail'
            : mode === 'resetdone'
              ? 'check'
              : undefined
        }
      >
        {titles[mode][1]}
      </AccessHeading>
      {!invitation && (mode === 'signin' || mode === 'signup') && providers.length > 0 && (
        <div className="cq-a-providers" aria-busy={loading}>
          {providers.map((provider) => (
            <button
              key={provider}
              className="cq-a-social"
              type="button"
              disabled={loading}
              onClick={() => void chooseProvider(provider)}
            >
              <span className={`cq-a-social-icon cq-a-social-${provider}`} aria-hidden="true" />
              {t(AUTH_PROVIDERS[provider].label)}
            </button>
          ))}
          <div className="cq-a-divider">
            <span>{t('access.auth.orWithEmail')}</span>
          </div>
        </div>
      )}
      {mode === 'provider' ? (
        <div className="cq-a-provider">
          {!invitation && signupFlow ? (
            <SignUp
              routing="hash"
              forceRedirectUrl={destination}
              signInUrl={`/sign-in?returnTo=${encodeURIComponent(destination)}`}
            />
          ) : (
            <SignIn
              routing="hash"
              forceRedirectUrl={destination}
              signUpUrl={`/sign-up?returnTo=${encodeURIComponent(destination)}`}
            />
          )}
        </div>
      ) : mode === 'resetdone' ? (
        <button
          className="cq-a-primary"
          type="button"
          disabled={loading}
          onClick={() => void run(() => finish('signin'))}
        >
          {t('access.copy.continue_to_careiq')}
        </button>
      ) : needsCode ? (
        <>
          <AccessError>{error}</AccessError>
          <button
            className="cq-a-primary"
            type="button"
            disabled={loading}
            onClick={() => void chooseMFA(mfa)}
          >
            {loading ? (
              <AccessLoading label={t('access.copy.one_moment')} inline />
            ) : (
              t('access.copy.send_verification_code')
            )}{' '}
            <span aria-hidden="true">→</span>
          </button>
        </>
      ) : (
        <form
          key={mode}
          className="cq-a-form"
          onSubmit={submit}
          aria-busy={loading}
          aria-describedby={error ? 'cq-access-error' : undefined}
        >
          <fieldset disabled={loading}>
            {['signin', 'signup', 'forgot'].includes(mode) && (
              <AccessField
                label={t(
                  patient || mode === 'forgot' ? 'access.auth.email' : 'access.auth.staffEmail',
                )}
                name="email"
                type="email"
                required
                autoComplete={mode === 'signin' ? 'username' : 'email'}
                value={email}
                onChange={(event) => setEmail(event.currentTarget.value)}
                autoCapitalize="none"
                spellCheck={false}
                placeholder={t(
                  patient || mode === 'forgot'
                    ? 'access.auth.personalExample'
                    : 'access.copy.you_practice_com',
                )}
              />
            )}
            {(mode === 'signin' || mode === 'signup') && (
              <AccessPassword
                creating={mode === 'signup'}
                label={mode === 'signup' ? t('access.auth.createPassword') : undefined}
                action={
                  mode === 'signin' ? (
                    <button
                      className="cq-a-link"
                      type="button"
                      onClick={() => switchMode('forgot')}
                    >
                      {t('access.auth.forgot')}
                    </button>
                  ) : undefined
                }
              />
            )}
            {mode === 'reset' && (
              <>
                <AccessPassword creating name="newpassword" label={t('access.copy.new_password')} />
                <AccessPassword creating name="confirm" label={t('access.copy.confirm_password')} />
              </>
            )}
            {['verify', 'resetcode', 'firstcode', 'mfa', 'recovery'].includes(mode) && (
              <AccessField
                name="code"
                label={
                  mode === 'recovery'
                    ? t('access.copy.recovery_code')
                    : t('access.copy.verification_code')
                }
                required
                autoComplete={mode === 'recovery' ? 'off' : 'one-time-code'}
                inputMode={mode === 'recovery' ? 'text' : 'numeric'}
                pattern={mode === 'recovery' ? undefined : '[0-9]{6}'}
                maxLength={mode === 'recovery' ? 100 : 6}
                placeholder={
                  mode === 'recovery' ? t('access.copy.enter_your_saved_code') : '000000'
                }
                hint={
                  mode === 'recovery'
                    ? t('access.copy.each_recovery_code_can_only_be_used_once')
                    : t('access.copy.enter_the_6_digit_code_you_can_paste_it_here')
                }
              />
            )}
            <AccessError>{error}</AccessError>
            <button className="cq-a-primary" type="submit">
              {loading ? (
                <AccessLoading label={t('access.copy.one_moment')} inline />
              ) : mode === 'signin' ? (
                t('access.auth.signIn')
              ) : mode === 'signup' ? (
                t('access.auth.continueVerification')
              ) : mode === 'forgot' ? (
                t('access.copy.send_reset_code')
              ) : mode === 'reset' ? (
                t('access.copy.update_password')
              ) : (
                t('access.copy.verify_continue')
              )}{' '}
              <span aria-hidden="true">→</span>
            </button>
          </fieldset>
        </form>
      )}
      {mode === 'signup' && <div id="clerk-captcha" />}
      <AccessStatus>{message}</AccessStatus>
      {['verify', 'resetcode', 'firstcode'].includes(mode) && (
        <div className="cq-a-actions">
          <button
            className="cq-a-link"
            disabled={loading || !!cooldown}
            type="button"
            onClick={() => void resend()}
          >
            {cooldown
              ? t('access.auth.resendCountdown', { seconds: formatNumber(cooldown) })
              : t('access.copy.resend_code')}
          </button>
        </div>
      )}
      {(mode === 'mfa' || mode === 'recovery') && (
        <div className="cq-a-actions">
          {signIn.supportedSecondFactors
            .filter(
              (f) =>
                ['totp', 'phone_code', 'email_code', 'backup_code'].includes(f.strategy) &&
                !(needsCode && f.strategy === mfa),
            )
            .map((f) => (
              <button
                className="cq-a-link"
                type="button"
                disabled={
                  loading || (['phone_code', 'email_code'].includes(f.strategy) && !!cooldown)
                }
                key={f.strategy}
                onClick={() => void chooseMFA(f.strategy as MFA)}
              >
                {['phone_code', 'email_code'].includes(f.strategy) && cooldown
                  ? t('access.auth.resendCountdown', { seconds: formatNumber(cooldown) })
                  : (
                      {
                        totp: t('access.copy.use_authenticator_app'),
                        phone_code: t('access.copy.send_a_text_message'),
                        email_code: t('access.copy.send_an_email_code'),
                        backup_code: t('access.copy.use_a_recovery_code'),
                      } as Record<string, string>
                    )[f.strategy]}
              </button>
            ))}
        </div>
      )}
      {(mode === 'signin' || mode === 'signup') && (
        <p className="cq-a-under">
          {t(signupFlow ? 'access.copy.already_have_an_account' : 'access.copy.new_to_careiq')}{' '}
          <Link
            className="cq-a-link"
            href={
              (signupFlow ? '/sign-in' : '/sign-up') +
              '?returnTo=' +
              encodeURIComponent(destination)
            }
            aria-disabled={loading}
            onNavigate={(event) => {
              if (locked.current) {
                event.preventDefault();
                return;
              }
              passEmail(email, destination, signupFlow ? 'signin' : 'signup');
            }}
          >
            {t(signupFlow ? 'access.auth.signIn' : 'access.auth.signUpTitle')}
          </Link>
        </p>
      )}
    </AccessShell>
  );
}
