# PHASE 5 PLAN — PRODUCTION RELIABILITY COMPOSITION

Status: EXECUTING
Date: 2026-07-31

## Mission

Wire the existing, tested reliability layer (tamper-evident audit trail, bounded
verifiable session memory, classified failure ledger) into the production
composition (`createPhase1System` / `createPhase2System` / CLI) so that every
production mission produces durable, verifiable, redacted reliability records —
without changing execution, routing, quota, retry, fallback, streaming, or
provider semantics.

## Evidence (repository is the source of truth)

- `src/core/system.ts:39` — `buildCore` constructs the executor with only
  `(providers, router, stateStore, traceStore, accountRegistry?, quotaManager?)`.
  `AuditTrail`, `SessionMemory`, `FailureLedger` are never constructed in any
  production path (`createPhase1System`, `createPhase2System`).
- `src/core/executor.ts:58-60` — the three components are optional constructor
  parameters; every reliability call site (`audit(...)`, `recordFailure(...)`,
  `sessionMemory?.record(...)`, memory injection at line 374-375) is gated on
  presence → production runs execute with all reliability records silently
  disabled.
- `tests/phase3.3_audit.test.ts:384` (B5) and `tests/phase3.4_memory.test.ts:333`
  (B3) codify the gap as "backward compatible": production missions write no
  audit/memory files. Phase 5 changes this contract deliberately (documented).
- Consequence: in the real product path (CLI `task`), a mission leaves only
  state/traces; the hash-chained tamper-evident audit (a security feature),
  failure classification records, and session memory — all built and tested in
  Phase 3 — are dead code in production.
- `src/core/evaluator.ts:24` `MIN_OUTPUT_CHARS = 20`; mock provider outputs
  (`"Mock result for n1"`, ~18 chars) fail deterministic evaluation →
  **enabling evaluation/recovery by default would break every production mock
  task**. Bounded recovery therefore stays an opt-in executor option (design
  unchanged); Phase 5 wires records, not behavior changes.

## Goals (each with verification)

| Goal | Outcome | Verification |
|---|---|---|
| G1 | Production missions write a tamper-evident audit trail | Integration + CLI tests; `AuditTrail.verify()` true |
| G2 | Production missions persist bounded, verifiable session memory | Integration tests; `SessionMemory.verify()` true |
| G3 | Production failures persist classified failure records | Forced dispatch/execution failure tests; `FailureLedger.read` |
| G4 | Doctor reports reliability wiring + verifies existing audit chains | Doctor tests incl. tamper detection (FAIL on tamper, exit ≠ 0) |
| G5 | `status <task>` surfaces audit integrity + failure/memory summary | CLI status tests |
| G6 | No secret in any new persisted artifact | Security test with a fake key through the real production path |
| G7 | Zero behavior change to execution/routing/quota/retry/fallback/streaming | Full existing suite stays green (with B3/B5 rewritten at unit level, documented) |

## Non-Goals

- No SQLite, no UI, no metrics platform, no external telemetry.
- No changes to `state.json`/`plan.json`/`mission.json` formats; no migration
  (production never persisted reliability records before; existing task dirs
  are untouched).
- No default evaluation/recovery in production (would fail every mock task —
  see evidence above); recovery remains an opt-in executor option.
- No new CLI commands; no change to `clean` semantics (task dirs only; durable
  reliability records at workspace root intentionally survive cleanup).
- No change to `ProviderAdapter`, router, policy, quota, retry/fallback,
  streaming, or account semantics.
- No change to the write-path contracts of `AuditTrail`/`SessionMemory`/
  `FailureLedger` (files remain `<taskId>.audit.jsonl` etc. at the store root —
  `tests/phaseR_workspace.test.ts` D1 stays intact).

## Architectural Constraints

- Core remains provider-agnostic; no provider-specific branches.
- All persisted data redacted before disk (existing `redactSecrets` reuse).
- All existing bounds preserved: memory ≤ 16 entries / 8,000 chars; recovery ≤
  2 attempts (unchanged, still opt-in); audit append-only per task.
- Reliability components stay optional at the executor level (unit contract
  unchanged: an executor built without them writes nothing).
- Doctor stays bounded: audit-chain verification capped (200 newest files).

## Acceptance Criteria

- AC1: `createPhase1System(root)` mission completes → `<taskId>.audit.jsonl`
  exists at root; `new AuditTrail(root).verify(taskId)` is true; events include
  `mission_started`, `node_started`, `node_completed`, `task_completed`.
- AC2: `<taskId>.memory.json` exists; digest verifies; contains a completion
  entry for the executed node.
- AC3: forced dispatch failure (all accounts disabled) → `<taskId>.failures.json`
  contains a record with `phase: "dispatch"`, `code: "no_route"`.
- AC4: execution failure whose message contains a fake API key → audit
  `node_failed`, failure record, memory entry all exist; **no file under the
  root contains the key value**; content carries `[REDACTED]`.
- AC5: `doctor` (and `doctor --strict`) exit 0 on a clean root and include the
  new reliability checks; a tampered audit file flips the integrity check to
  FAIL (exit 1) without printing secret content.
- AC6: `status <taskId>` shows audit integrity + failure/memory summary lines.
- AC7: full suite green (694 existing incl. rewritten B3/B5 + new phase 5
  suite); `test:integration` skips cleanly; workspace clean at closure.

## Exit Criteria

- All AC1–AC7 demonstrably satisfied with tests.
- `npm test` all green; `npm run doctor` and `npm run check:secrets` exit 0.
- Independent audit traces the production path (CLI `task` → artifacts on
  disk → verify) and finds no in-scope correctness or security blocker.
- Documentation updated (this plan, phase-5-report.md, README).

## Regression Rule

Every fixed bug: reproduce → failing test → verify failure reason → minimal fix
→ green → related tests → full suite. No test deletion/weakening; the only
modified tests are B3/B5 whose contract genuinely changes (production now wires
the reliability layer) and the change is documented in the report.
