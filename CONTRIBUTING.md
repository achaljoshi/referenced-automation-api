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

`npm test` builds first (`pretest`) and runs the drift guards as the framework-compliance scenarios in `features/framework-compliance.feature` (a variable the code reads must be documented in `.env.example` and the README "Configuration reference" table, a secret in `.env.local.example`; a documented variable must still be read; every `bin` has an npm script; docs say `npm run curl-to-tests -- ...` inside this repo and `npx api-curl-to-playwright` only for a project that depends on this package). Add or rename an environment variable: update those three files in the same change.

Every test is a scenario in `features/` using the existing steps (`src/bdd`, `features/steps`) - including tests of the framework itself (drift guards, units of a class or function, oracles of the steps), which use the internal step vocabulary in `features/steps/`; the README "Testing this package itself" says which feature covers what. The only exception is compile-time typing assertions, which live in `tests/support/typingAssertions.ts` and are enforced by `npm run typecheck`.

Update `CHANGELOG.md`. This repo is in the chain `utils` -> `api`/`ui` -> `sap` -> `ui-api`: repackage after a change and re-test `ui-api`.

## BDD-only tests (family rule, decided 2026-12-20; scope corrected 2026-12-29)

This repo is one of the three **consumer repos** in the `referenced-automation-*` family
(`api`, `ui`, `ui-api`): **every test in this repo must be a playwright-bdd test** — a
`.feature` file plus step definitions (`features/`, `features/steps/`, `src/bdd/`).
Plain Playwright `*.spec.ts` tests are not allowed here.

- New tests are written as scenarios from the start. Do not add a plain `*.spec.ts`.
- Support code is not a test and is unaffected: `tests/support/**`, step definitions, and
  (in `ui-api`) `tests/auth.setup.ts` stay as plain TypeScript.
- Framework-internal behaviour is tested through scenarios too, using internal step
  vocabulary — not by keeping a plain spec "just for the library".
- Converters and recorders in the consumer repos must generate `.feature` + steps, never
  specs. (The converters in the utility repos generate `.feature` files too — that is
  their product, for consumers to run.)
- The **utility repos** (`utils`, `sap`, `sas`) are **exempt** from this rule: they hold
  each system's functions and test them with plain unit specs, and have no BDD. Do not
  "fix" that. SAP/SAS behaviour scenarios live in `ui-api` only (the SAS ones under
  `features/sas/`, the SAP ones as its `sap-*.feature` scenarios), because a consumer of
  `sap`/`sas` necessarily has `ui` + `api` too — hosting them here would create
  dependency cycles.
- History: the plain specs that existed when this rule was decided are inventoried in
  `docs/BDD_CONVERSION.md` with a category, a target feature and a DONE disposition for
  every file. This repo's conversion is complete: the plain project is removed from
  `playwright.config.ts` (the `bdd` project is the only project) and no plain spec remains.
