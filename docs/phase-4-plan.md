# PHASE 4 PLAN — LIVE CREDENTIAL VERIFICATION PIPELINE

## Decision

**Candidate A — Live Credential Verification Pipeline** (selected; see `docs/phase-4-report.md` §2 for evidence).

## Mission

Give the system an opt-in, credential-gated, bounded, non-secret way to prove that the real
provider transports (health, execute, streaming, error classification) and the executor-level
quota reconciliation actually work against live provider endpoints — and to report the truth
(PASS / FAIL / SKIP) per provider without ever printing a credential and without ever making a
missing credential look like a successful verification.

## Goals (each with verification method)

| # | Goal | Verification |
|---|---|---|
| G1 | New CLI command `verify` operating on Phase 2 real providers only | CLI smoke test: `node src/cli/index.ts verify` without credentials → per-provider SKIP, exit 0 |
| G2 | Masked credential presence: env name + presence + length only, never the value | Unit tests + `check:secrets` + assertion that JSON output excludes synthetic key material |
| G3 | Bounded real checks per provider: health, execute, streaming, error classification | Unit tests assert request bounds (`maxTokens`, prompt size, timeouts, per-provider request cap); code constants in `LIVE_VERIFY_BOUNDS` |
| G4 | Honest status semantics: missing credential → SKIP (never PASS); real failure → FAIL; exit 0 only when no FAIL; exit 1 on any FAIL | Unit tests with scripted providers (all-pass → VERIFIED; execute-failure → FAIL; no credential → SKIP; exit-code mapping) |
| G5 | Deep live coverage added to the 5 integration suites: streaming, tools, structured output, error classification, executor-level quota reconciliation | Suites extended, still gated; run without credentials → cleanly skipped, 0 failures |
| G6 | No secret leakage anywhere in the pipeline | `check:secrets` exit 0; unit test asserts masked/report output never contains key material |
| G7 | Full regression: default suite remains green; doctor exit 0 | `npm test`, `npm run doctor` |
| G8 | Documentation matches implementation with honest labels | `docs/phase-4-plan.md`, `docs/phase-4-report.md`, README command list |

## Non-goals

- SQLite / durable persistence migration (Candidate B — rejected: no demonstrated correctness
  failure of the atomic file-based state; premature).
- Web/Desktop UI (Candidate C — rejected: presentation layer before the core is live-verified).
- New providers, new tools, model training, cloud infrastructure, CI setup.
- Credential storage — credentials remain environment-only.
- TypeScript compiler toolchain (repository intentionally operates without `tsc`).
- Wiring `AuditTrail` / `SessionMemory` / `FailureLedger` into `createPhase2System` production
  composition (documented gap from the Phase 4 gate; out of scope, tracked as deferred work).
- Live retry-policy verification, live fallback across providers.
- Changing existing CLI commands, exit codes, or provider behavior.

## Architectural constraints

- `ProviderAdapter`, Router, Executor, Quota, Policy, Security, CLI contracts unchanged.
- Core remains provider-agnostic: the verify module consumes `ProviderAdapter` + `CredentialResolver`
  only; the only per-provider data it uses are env-var names (from the resolver) and
  `account.authenticationMethod` (provider-agnostic metadata). No provider API imports, no
  provider-specific conditionals in core logic.
- Credentials environment-only; disabled accounts never touched; mocks never "verified".
- No new dependencies (Node 24 primitives + existing `@google/genai` only).

## Acceptance criteria

- AC1 `node src/cli/index.ts verify` with no credentials: per-provider SKIP, masked presence shown,
  no secret material in output, exit 0.
- AC2 `--json` flag emits the same masked report machine-readably.
- AC3 Unit tests prove PASS/FAIL/SKIP and exit-code mapping with scripted providers.
- AC4 Extended live suites run (no credentials) → skipped cleanly; `npm run test:integration:*`
  scripts unchanged and runnable; new `npm run test:integration` runs all five.
- AC5 `npm test` green including new unit tests; doctor and check:secrets exit 0.
- AC6 `start` and unknown-command help text mention `verify`.

## Exit criteria

- All acceptance criteria met.
- No tests weakened or removed; no `.skip`/`.only` in the default suite.
- No new secrets; workspace hygiene preserved.
- Independent final audit passes; Phase 4 classified honestly
  (expected: COMPLETE WITH ACCEPTED LIMITATIONS — live results UNVERIFIED because no credentials
  are available in this environment; the pipeline itself is IMPLEMENTED and TESTED).
