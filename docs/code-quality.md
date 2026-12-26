# Code quality

## Everyday conventions

Use `pnpm format` to format source and configuration files, and `pnpm format:check` to verify them. Prettier owns indentation, wrapping, quotes and punctuation. The 100-character print width is a target; SQL and other indivisible strings can be longer. `.prettierignore` lists the exclusions.

Use `pnpm lint` for code rules and `pnpm typecheck` for compiler checks. Fix the underlying issue before considering a targeted, explained exception. Adding `void` to a promise only signals intentional detachment; it does not handle a rejected promise.

Naming should explain the domain and the role of the value:

- Prefer `tenant`, `patient`, `documentVersion`, `deliveryIntent`, `selectedRequirement` and `requestPayload` in substantial functions. Short loop indices and conventional request/response names are reasonable in a small scope.
- Name helpers for their action: `recordDeliveryEvent`, `ensureDeliveryFollowUp`, `presentRequirement` and `patientDisplayName` reveal more than `event`, `attention`, `projection` and `display`.
- Include units where values could be confused: `timeoutMs`, `retryAfterSeconds`, `sizeBytes`, `amountCents`. Distinguish timestamps (`expiresAt`) from local calendar dates (`appointmentDate`). Keep boolean names meaningful, such as `isLoading` or `hasPermission`.
- Keep public API properties, event names, error codes and SQL identifiers stable. An internal naming cleanup is not permission to rename a wire contract or database column; that needs a separate compatibility and migration plan.

## Types and errors

Use concrete record shapes for helpers that need a small, known set of fields, and generics when collection helpers should keep their input type. External input starts as `unknown` and becomes a domain type only after validation.

Replacing `any` with `as SomeRow`, `as unknown as SomeRow` or an unconstrained generic cast does not prove the data has that shape. `eslint-suppressions.json` records the existing `any` annotations, and ESLint fails when a file's count grows or a suppression becomes stale. Remove obsolete entries with `pnpm exec eslint apps/api --prune-suppressions`; do not enlarge the baseline to accept new debt.

Reuse `WorkflowError` and `AccessError` where they fit. Preserve status codes, stable client error codes, safe public messages, retry headers and failure-audit behavior. Unknown errors must stay generic to clients. Changes here need failure-path tests.

## Coverage policy

[`coverage-policy.json`](../coverage-policy.json) is the source of truth for coverage targets and thresholds. The runner uses c8 and includes untested files. Reports belong under the ignored `coverage/` folder.

- API coverage combines unit and database integration tests. Web and marketing Node tests do not measure component or browser behavior; Playwright is a separate required check.
- Release coverage needs an isolated loopback `careiq_test` database, and rejects failed, skipped, TODO or undiscovered suites.
- Raise thresholds as meaningful tests are added. Do not lower them, narrow the source list, exclude difficult files or add coverage-ignore comments to make a build pass.
- Changed business logic needs tests for success, invalid input, denied access and any relevant concurrency or idempotency behavior.
- `pnpm coverage:changed` requires 80% coverage of changed executable lines. Set `COVERAGE_BASE_SHA` to the reviewed base commit; CI supplies it.

## Adding a workflow command

Staff commands live in `apps/api/src/services/workflow/commands/`, one file per area. Add a handler to the matching file and list it in that file's exported map. The dispatcher in `workflow.service.ts` supplies the transaction, tenant scope, idempotency check and audit record; the handler checks the revision and applies the change. Add a case to `workflow-commands.test.ts`.

## Refactor priorities

1. **Workflow workspace:** separate snapshot and schedule loading, selection and navigation state, and modal and form behavior into focused hooks and components. Preserve cancellation, stale-response protection and access-denial resets.
2. **Schema organization:** group related declarations while preserving exports, foreign-key dependencies and migration history. Do not edit applied migrations.
