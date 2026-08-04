# Phase 8 — Observability & Operations Hardening: Report

Status: **COMPLETE — VERIFIED** · Date: 2026-08-01 · Baseline: 742/742 · Final: **774/774 pass, 0 fail**

## 1. What changed (by file)

### New module: `src/core/ops.ts`
Single derived-state observability contract used by CLI/doctor/dashboards:
- `STATUS_JSON_SCHEMA_VERSION = 1`, `STATUS_JSON_MAX_TASKS = 50`.
- `deriveTaskStatus(state, now)` — reuses persisted `TaskState.status`; derives `operational` (`active` = fresh in-flight marker within `ACTIVE_TASK_GRACE_MS`, `stale` = old marker) and `health` (`healthy`/`degraded`/`unknown`). Nothing is invented: `unknown` only for states with no defined health; `stale` requires a persisted marker.
- `correlationKey(taskId, nodeId, timestamp)`; `runId` groups all attempts of one execution run.
- `providerOperationalStatus(health)` → `available`/`unavailable`/`unknown`.
- `quotaStatusView(account)` → `{source, remainingRequests, remainingTokens}` or `null` when unknown — numbers are never fabricated.
- `statusReport(root, providers, now)` — authoritative task set from `listTaskDirs` (never misreads `.ai-os` or stray dirs); corrupted → `status:"corrupted"`/degraded; interrupted overrides; scan failure → `unknown` (never healthy); tasks newest-first, capped at 50; providers via health check with graceful fallback.

### `src/core/workspace.ts` — F9 + D1 support
- `cleanStaleTasks` now also removes orphaned side-store records (`<taskId>.audit.jsonl`, `.memory.json`, `.failures.json`) — **only** when the owning task dir no longer exists; never for live tasks, never arbitrary files; honors `dryRun`; result gains `removedOrphanSideFiles`.
- New helpers: `listOrphanedSideFiles`, `listStaleTmpFiles`, `corruptedTaskScan` (task dirs only, unparseable `state.json`).

### `src/core/doctor.ts` — D1–D4
- "Task state": now detects and fails on corrupted task state (D1) even when the manifest is current.
- New "Record integrity": memory digests (`SessionMemory.isCorrupt`) + failure-ledger parseability (D3).
- New "Orphaned records" (D2) and "Stale temp files" (D4).
- "Audit integrity": now also verifies memory digests (tampered memory fails the check).
- D5/D6 remain documented-by-design: provider checks informational; audit verification capped at newest 200.

### `src/core/executor.ts` — trace/failure quality
- `runOnce` generates one `runId` per execution run (`run_<taskId>_<timestamp36>`), attached to every trace and failure record of that run (retry/fallback/recovery grouped).
- Success/blocked/no-route/recovery/failure paths record `providerId`, `accountResourceId`, `fallbackUsed` (`index > 0`), `recoveryAttempts`, and a `quotaSnapshot` (`source` + remaining requests/tokens, or `null` when unknown).
- Warnings are redacted at write time (defense-in-depth: previously only at display).
- Fixed a latent scope bug: `recoveryRuns` was declared inside `try` but read in `catch` (ReferenceError swallowed by `effect()` → missing traces); hoisted before the `try`.

### `src/core/{types,tracing,failureRecord,atomicStore}.ts`
- `RunTrace` gains optional `providerId`, `accountResourceId`, `runId`, `fallbackUsed`, `recoveryAttempts`, `quota`; `FailureRecord` gains `runId`.
- `tracing.ts`: `TRACE_MAX_ENTRIES_PER_TASK = 200` retention cap applied atomically (read-modify-write via `writeTextAtomic`); audit chains intentionally left unbounded (truncation destroys SHA-256 tamper-evidence).
- `atomicStore.ts`: exports `renameWithRetry`, adds `writeTextAtomic`.

### `src/cli/index.ts`
- `status --json`: versioned schema; single-task mode (derived health/operational, correlation key, warnings, reliability summary) and workspace list mode (full `statusReport`); empty workspace returns the full report; fixed `--json` being parsed as a task id.
- Human `status`: one honest health line — `سليمة` / `متدهورة (reasons)` / `غير معروفة` — never renders unknown as healthy; 50-task display cap with `… وN مهمة أخرى`.
- `clean`: prints removed orphaned side-store records (including under `--dry-run`).
- New `reliabilitySummary()` helper shared by JSON and human output.

### Test isolation (F10)
`agents_and_cli`, `edge_cases`, `orchestrator_and_recovery`, `phase2.8a_integration`, `phase2.8b_audit`, `phase2.11_hardening` isolated to temp roots (`TEST_ROOT` per file, per-call `testRoot()`, CLI fixtures with absolute CLI path + `CLI_CWD`). Full suite leaves repo `workspace/` with only `.ai-os`.

### New tests: `tests/phase8_observability.test.ts` (32 tests, 7 blocks)
- A: derived-status contract (pure) — healthy/degraded/unknown, stale vs active.
- B: `statusReport` — empty healthy, corrupted, interrupted, orphans + stale tmp, 50-cap, null quota.
- C: doctor — clean run incl. new check names; D1 corrupted state; D2 orphans; D3 tampered memory digest fails Audit integrity; corrupt failure ledger fails Record integrity; D4 stale tmp.
- D: cleanup — orphans removed / live-task records and unrelated files untouched; dry-run honored; stale-vs-fresh `.tmp`; `corruptedTaskScan` ignores non-task dirs.
- E: trace correlation — fallback metadata + quota on the fallback trace; one shared `runId` across traces and failure records with `recoveryAttempts = MAX_RECOVERY_ATTEMPTS`; 200-cap drops oldest; write-time redaction.
- F: CLI — `status --json` healthy/degraded/single-task, human health line, `clean`/`--dry-run` orphan output, 50-cap truncation hint.
- G: `quota: null` recorded in traces for a provider with UNKNOWN quota (built with a custom always-success provider; mocks self-manage quota so they cannot represent `null`).

## 2. Validation
- `npm test`: **774/774 pass, 0 fail** (`p8_full2.log`; also 773/773 in `p8_full1.log`; 742/742 twice mid-implementation).
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (honest skip, no credentials).
- Repo `workspace/` after the final run contains only `.ai-os`.

## 3. Accepted limitations (documented, not defects)
- Audit chains intentionally unbounded — appending-only SHA-256 chain; truncation would destroy the tamper-evidence property. Verification is bounded (doctor caps at newest 200).
- Provider checks are informational (D5): exit 0 with missing keys is the documented local Phase-1 contract; the message states the state.
- Human `status` count includes non-task dirs (pre-existing readdir behavior); JSON mode uses the authoritative task set.
- Trace retention (200/task) is a documented retention policy; audit remains the full history.
