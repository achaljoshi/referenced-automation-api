# Contributing to referenced-automation-api

The shared rules (tests with negative controls, no hard waits, no secrets, ADRs, review checklist, deprecation policy) are in
[`referenced-automation-utils/docs/governance/CONTRIBUTING.md`](../referenced-automation-utils/docs/governance/CONTRIBUTING.md).
Release and upgrade steps: [`RELEASING.md`](../referenced-automation-utils/docs/governance/RELEASING.md). Decisions: [`docs/adr`](../referenced-automation-utils/docs/adr/README.md).

## Before you push
```bash
npm run lint && npm run typecheck && npm test && npm run security
```
```powershell
npm run lint; npm run typecheck; npm test; npm run security     # Windows PowerShell 5.1 has no &&
```

`npm test` builds first (`pretest`) and runs the drift guards: `tests/envDocs.spec.ts` (a variable the code reads must be documented in `.env.example` and the README "Configuration reference" table, a secret in `.env.local.example`; a documented variable must still be read) and `tests/windowsDocs.spec.ts` (every `bin` has an npm script; docs say `npm run curl-to-tests -- ...` inside this repo and `npx api-curl-to-playwright` only for a project that depends on this package). Add or rename an environment variable: update those three files in the same change.

A test of what the API does for a person (a request, a login, paging, a retry, a mock answer) is a scenario in `features/` using the existing steps (`src/bdd`, `features/steps`); a test of the framework itself (drift guards, units of a class or function, oracles of the steps) is a plain `*.spec.ts` in `tests/` - the README "Testing this package itself" says which is which.

Update `CHANGELOG.md`. This repo is in the chain `utils` -> `api`/`ui` -> `sap` -> `ui-api`: repackage after a change and re-test `ui-api`.

## BDD-only tests (family rule, decided 2026-12-20 — conversion in progress)

This repo is one of the five BDD-only repos in the `referenced-automation-*` family
(`api`, `ui`, `sap`, `sas`, `ui-api`): **every test in this repo must be a playwright-bdd
test** — a `.feature` file plus step definitions (`features/`, `features/steps/`, `src/bdd/`
or, in `sap`, `src/gui/steps.ts`). Plain Playwright `*.spec.ts` tests are not allowed here.

- New tests are written as scenarios from the start. Do not add a plain `*.spec.ts`.
- Support code is not a test and is unaffected: `tests/support/**`, step definitions, and
  (in `ui-api`) `tests/auth.setup.ts` stay as plain TypeScript.
- Framework-internal behaviour is tested through scenarios too, using internal step
  vocabulary — not by keeping a plain spec "just for the library".
- Converters and recorders in this family must generate `.feature` + steps, never specs.
- `referenced-automation-utils` is **exempt** from this rule: it is a pure utility repo
  imported by the other projects and has no BDD. Do not "fix" that.
- Transition: the plain specs that existed when this rule was decided are inventoried in
  `docs/BDD_CONVERSION.md` with a category and a target feature for every file. Until this
  repo's conversion phase completes and the plain project is removed from
  `playwright.config.ts`, those listed specs may still run — anything not listed there may not.
  Where an older section of this file (or the README) says framework tests are plain specs,
  this section supersedes it; the older text is rewritten in the conversion phase.
