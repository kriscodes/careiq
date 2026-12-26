# Little hello authentication

The approved Little hello design now styles CareIQ sign-in, account creation, email verification, password recovery, MFA/recovery, invitation handoff and required session tasks. Shared practice setup and access states use the same wordmark, typography and blue controls. The application keeps white surfaces under a dark computer preference.

## Interface

Authentication uses a small blue companion, Caprasimo headings, local Nunito Sans body text, one clear form column and the footer “A little more room to care.” English and Spanish copy share the same hierarchy. Fonts and provider artwork are served from `apps/web/public/brand/`; fonts include their licenses. No external font request is required.

Inputs retain password-manager autocomplete, visible labels, keyboard focus, show/hide controls and mobile sizing. Deliberate actions lock their controls while in flight; passive session updates leave the form stable. Verification and reset flows retain code resend cooldowns, redacted errors and safe return destinations. Password reset still signs out other sessions. Invitations retain the provider ticket when changing accounts, and accepted team invitations still require owner confirmation and location assignments.

## Social sign-in configuration

The custom buttons support Google, Microsoft and Apple through the installed Clerk SDK's `signIn.sso` and `signUp.sso` methods. Configure only connections already enabled and verified in the target Clerk instance:

```dotenv
NEXT_PUBLIC_CAREIQ_AUTH_PROVIDERS=google
```

This public build-time allowlist accepts `google,microsoft,apple`, removes duplicates and ignores unrecognized names. An empty value shows no direct provider buttons. Sign-in and signup show configured providers directly above the email form. The local review uses Google. Clerk still handles callback, challenge and invitation screens. Before a future release, confirm the target allowlist includes every supported social connection.

Callbacks return through the existing sign-in/sign-up hash route and required session tasks. Return destinations are clamped to approved application routes. Changing this variable requires a rebuild and does not enable a connection in Clerk. This implementation did not change hosted provider settings.

## Local sign-in review

Open [staff sign-in](http://localhost:3101/sign-in), [create an account](http://localhost:3101/sign-up), or [patient paperwork](http://localhost:3101/patient-paperwork). Use email and password for the five QA identities. The Google button uses the identity chosen at Google. The staff and patient forms have distinct guidance, help text and return destinations in English and Spanish.

- Account links carry the email in memory during a same-tab transition. A fresh load starts clean unless Clerk has a pending verification. Passwords and codes stay on their own forms. The eight-character hint tracks length only. Clerk validates the password.
- When no practice is linked, check the displayed email, switch accounts, review invitations or deliberately start setup. Existing memberships remain selectable. A required organization task stays with Clerk, and CareIQ still checks founder eligibility before practice creation.
- An empty patient library offers an account switch that preserves the requested copy. A patient still needs verified access. An empty list alone cannot establish that a different address is correct.

Local browser coverage includes the running Next.js forms without submitting credentials, plus isolated tests for verification, recovery, social redirects and membership states. Use the [manual acceptance walkthrough](qa-auth-manual-checks.md) for real passwords, codes and delivery. Complete a separate Google return with an unlinked account to verify the hosted session task.

## User types and authority

| User type | Verified local behavior |
| --- | --- |
| Practice owner | Account authentication remains separate from ownership. Existing owner onboarding, management, transfer and suspension protections remain authoritative. |
| Administrator | Accepting an invitation alone provides no practice/location access. An owner must activate membership and location assignments; capabilities follow explicit provider permissions. |
| Team member | Same invitation/activation boundary; sign-in or signup does not grant access. |
| Configured staff role | The configured clinician role is exercised in the database matrix. Unknown invitation roles are rejected. |
| Adult patient | Uses the shared identity flow; completed-copy access additionally requires the existing verified adult-self account binding. Foreign, missing and revoked grants remain denied. |
| Guardian/representative | No supported authority or invitation flow is introduced. |

Authentication and access emails use the [Little hello email renderer and activation guide](little-hello-emails.md). Identity emails do not invent a practice role; patient messages contain no identity or clinical details. Clerk remains responsible for authentication email delivery. The code includes offline export and guarded template activation tooling; provider activation and actual inbox acceptance remain separate release work.

## Review and verification

Open [local sign-in](http://localhost:3101/sign-in) after starting the existing isolated local environment. The [QA test account guide](qa-test-accounts.md) explains the dedicated development identities, private credential handoff and remaining role setup. The [October 21 verification record](https://github.com/kriscodes/careiq/blob/d7cecfdf2ecaed9b92b9bbbd726e5096cc44f9bf/docs/verification/little-hello-2026-10-21/README.md) records browser, database, build and email checks with their limits.

Actual provider login, password reset mail, invitation delivery/redemption and Gmail/Apple Mail/Outlook rendering require the dedicated test identities, their remaining access setup and a reviewed provider-template rollout. Record completed real-account checks separately from the earlier component evidence. Controlled provider mocks prove the local transitions, not delivery by a hosted authentication provider.

## Owner review follow-up

The [October 30 owner review](https://github.com/kriscodes/careiq/blob/d7cecfdf2ecaed9b92b9bbbd726e5096cc44f9bf/docs/verification/owner-ux-2026-10-30.md) records the shared-header correction, single owner-access back action, persistent settings header and bottom Done button, localized U.S. time-zone choices, blue hover states and typed ownership confirmation. The confirmation is also checked against the current practice and recipient by the API. It records the explicit QA owner restoration and distinguishes the owner’s user-reported successful code sign-in from remaining password-reset acceptance.


## Practice Home and personal account follow-up

The October 30 local update replaces the location-selector dead end with Practice Home, adds four settings tabs and shared branded loading, and separates owner-only practice transfer from personal archive/deletion. Archive immediately denies application access and confirms provider sign-in blocking; deletion is a tracked request. Support restoration retains existing records and permissions. See [implementation, verification and remaining acceptance](https://github.com/kriscodes/careiq/blob/d7cecfdf2ecaed9b92b9bbbd726e5096cc44f9bf/docs/verification/practice-home-2026-10-30.md) and [restoration](personal-account-restoration.md).
