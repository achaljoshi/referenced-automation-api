# BDD conversion traceability — referenced-automation-api

Phase 0 (2026-12-20), branch `muse/bdd-only`. One row per plain `*.spec.ts` under `tests/` at the Phase 0 baseline.
Categories per BDD_ONLY_CONVERSION_PLAN §2: A convert · B convert via internal steps · C meta/guard · D regenerate · E merge/delete (candidate — only after the line-by-line coverage check in that repo's phase).
`UNCERTAIN` in a row means the classification or approach genuinely needs a decision in that repo's phase — it is not a guess dressed up as a fact.

**Inventory: 16 plain specs, 15 existing feature files.** Category totals: A=3, B=10, C=2, D=1, E=0.

Existing features: `features/authentication-resilience.feature`, `features/authentication-schemes.feature`, `features/authentication.feature`, `features/base-url.feature`, `features/graphql-and-files.feature`, `features/http-methods.feature`, `features/mock-service.feature`, `features/paging-fails-loudly.feature`, `features/paging-through-results.feature`, `features/protocols-and-redirects.feature`, `features/request-bodies.feature`, `features/resilience.feature`, `features/retry-policy.feature`, `features/scenario-data.feature`, `features/users.feature`

| Spec | Cat | Existing feature coverage | Target feature / steps | Disposition |
|---|---|---|---|---|
| `tests/apiAdvanced.spec.ts` (402 lines) | A | Partial: retry-policy/resilience features exist; polling/conveniences not covered | Extend features/retry-policy.feature + features/resilience.feature with polling scenarios | Convert; timing assertions (poll budget vs test timeout) need step-level support — see Uncertainties |
| `tests/apiClient.spec.ts` (162 lines) | A | Partial: http-methods/request-bodies/users cover methods/bodies; header-CRUD persistence not scenario-covered | Extend features/http-methods.feature, features/request-bodies.feature, features/users.feature | Convert |
| `tests/apiFixtures.spec.ts` (166 lines) | B | None | New features/api-fixtures.feature with internal steps in src/bdd (fixture/project-config vocabulary) | Convert via internal steps — UNCERTAIN: Test-count extraction found 0 test() calls (tests likely generated via loops/projects) — actual case count must be confirmed in Phase 1a before conversion sizing |
| `tests/assertions.spec.ts` (145 lines) | B | Partial: graphql-and-files covers GraphQL happy path only | Extend features/graphql-and-files.feature; new features/response-assertions.feature | Convert via internal steps — UNCERTAIN: Contains TypeScript-typing assertions for BDD steps ('BDD equality steps are typed') that a scenario cannot express directly — disposition for that part is UNCERTAIN (compliance feature vs typecheck gate) |
| `tests/auth.spec.ts` (151 lines) | A | Partial: authentication* features cover schemes; IdP exchange-log masking/timeout not covered | Extend features/authentication.feature + features/authentication-resilience.feature | Convert |
| `tests/baseUrl.spec.ts` (63 lines) | B | Partial: base-url.feature covers end-to-end base URL use, not joinUrl unit semantics | Extend features/base-url.feature with joinUrl internal steps | Convert via internal steps |
| `tests/curlConverter.spec.ts` (871 lines) | B | None | New features/curl-converter.feature; prerequisite: plan §5 converter output change | Convert via internal steps after converter emits BDD; do NOT hand-convert its generated-test expectations before that — UNCERTAIN: 871 lines / ~54 tests — largest api spec; may need splitting across several features |
| `tests/envDocs.spec.ts` (589 lines) | C | N/A — meta/guard | features/framework-compliance.feature (per plan D1 recommendation) | Convert to compliance feature (D1) |
| `tests/generated/examples.spec.ts` (321 lines) | D | N/A — generated output | Regenerate from curl/ via converted api-curl-to-playwright as features | Regenerate; delete plain output |
| `tests/mock/mockServer.spec.ts` (131 lines) | B | Partial: mock-service.feature covers the in-process mock service feature, not MockServer class semantics | New features/mock-server.feature with MockServer steps in src/bdd | Convert via internal steps |
| `tests/mock/recorder.spec.ts` (141 lines) | B | None | New features/record-replay.feature (plan §5a record-and-play steps) | Convert via internal steps; §5a acceptance applies |
| `tests/mock/routeMock.spec.ts` (65 lines) | B | Partial: mock-service.feature is adjacent, not route-mock semantics | New features/route-mocking.feature | Convert via internal steps |
| `tests/remote/remoteRequestContext.spec.ts` (312 lines) | B | Partial: ui-api remote-host.feature is a different repo/level | New features/remote-host.feature against the stand-in agent only | Convert via internal steps |
| `tests/remoteFixtures.spec.ts` (80 lines) | B | None | Extend features/remote-host.feature (api) with remote-fixture scenarios | Convert via internal steps |
| `tests/utilsContract.spec.ts` (34 lines) | B | None | New features/utils-contract.feature (thin steps over utils calls) | Convert via internal steps |
| `tests/windowsDocs.spec.ts` (282 lines) | C | N/A — meta/guard | features/framework-compliance.feature (per plan D1 recommendation) | Convert to compliance feature (D1) |

Notes: test counts were extracted statically; specs that generate cases dynamically report 0 extracted `test()` calls and are flagged in their row. No spec has been converted yet — this table is the Phase 0 deliverable and the checklist for this repo's conversion phase.
