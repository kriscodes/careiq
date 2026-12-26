# CareIQ working instructions

These rules apply to AI coding agents and to anyone else changing this repository.

## Working in the checkout

- Work in the existing checkout and preserve uncommitted changes. Do not clone a fresh copy, fetch or pull as part of routine work.
- Before changing an application, read the installed framework guidance. Both frontends use a recent Next.js version; its guides are in `node_modules/next/dist/docs/` inside each app.
- Follow the naming, type and coverage rules in [code quality](docs/code-quality.md).

## Data and credentials

- Use isolated loopback databases for local review and automated database tests. Never use the hosted development database for migration replay or destructive tests.
- Never commit credentials, session tokens or patient information. Use synthetic records.

## Documentation

- Keep architecture decisions, design handoffs and guides under `docs/`, linked from the README or the relevant guide.
- Keep test logs, screenshots and one-off verification records out of Git. Attach them to the pull request or CI run instead.
- Update the existing Software Kanban records in Notion to reflect verified completion and remaining acceptance work.
