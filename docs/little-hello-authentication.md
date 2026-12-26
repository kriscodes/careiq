# CareIQ sign-in and account creation

## Configuration

The web app shows email and password by default. To show **Continue with Google**, enable the Google connection and its callbacks in the deployment’s Clerk instance. Set the public build variable `NEXT_PUBLIC_CAREIQ_AUTH_PROVIDERS=google` and rebuild the web app. Only list providers configured for that deployment. The comma-separated list also accepts `microsoft` and `apple`.

## Review the flow

- Open `/sign-in` and `/sign-up` in English and Spanish. Follow the account links in one tab. The email carries over in memory for up to 15 seconds. Passwords and codes stay on their own forms. A fresh page load starts clean unless Clerk has a pending attempt.
- Try a short password, then one with eight or more characters. The hint checks length. Clerk enforces the password policy. Confirm that changing the email during verification clears the password.
- For an account without a linked practice, check the displayed email, switch accounts, view invitations or choose to start setup. Required organization tasks stay with Clerk. CareIQ checks eligibility before practice creation.
- Follow a patient paperwork link and check the patient guidance and help. Switching accounts from an empty library preserves the requested copy. Access still requires a verified patient grant.
- With a configured test identity, complete a hosted Google return from both forms and check that any required session tasks run before the destination opens.

The isolated browser tests simulate the provider and do not submit credentials to Google or send real verification emails.
