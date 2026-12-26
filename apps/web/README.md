# CareIQ Web

Next.js client for the patient and appointment slice. Run from the repository root with `pnpm --filter ./apps/web dev`; the local web port is 3001.

The v0.1 workspace uses white surfaces, restrained green accents, system fonts, patient search, day/week navigation, and centered patient/appointment dialogs. The practice picker lists existing Clerk memberships and the API confirms practice and location access before showing records. Dates are shown in the browser's visibly labeled local timezone.

Developer notes sit outside the staff application. `NEXT_PUBLIC_DEVELOPER_NOTES` controls their visibility: enabled by default in development unless set to `false`; always hidden in a production build. The flag only controls explanatory UI; it does not enable mock data, disable authentication, or change API writes.

The architecture panel is a static explanation, labeled “Illustrated architecture — not live telemetry.” The running application saves records through the configured API/database; use synthetic data.

See the [v0.1 design](../../docs/design/v0.1.md), [architecture walkthrough](../../docs/architecture-walkthrough.md), and [development and deployment](../../docs/development.md) for the design contract, source-backed flow, environment variables, Clerk setup, checks, and hosting commands.

Authentication, onboarding, production safeguards and the three web acceptance test layers are documented in [web production readiness](../../docs/web-production-readiness.md).
