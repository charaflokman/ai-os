# Phase 8 — Observability & Operations Hardening

Status: **COMPLETE — VERIFIED** (final suite 774/774 pass, 0 fail; all gates green; workspace clean)

## 1. Baseline (Step 1) — exact results

| Command | Result | Notes |
|---|---|---|
| `npm test` | **742/742 pass, 0 fail** (33.4 s) | baseline `p8_baseline_test.log` |
| `npm run doctor` | exit **0**, all `[OK]` | `p8_baseline_doctor.log` |
| `npm run check:secrets` | exit **0** (`doctor --strict`) | `p8_baseline_secrets.log` |
| `npm run test:integration` | exit **0**, honest SKIP (no credentials) | `p8_baseline_integration.log` |

**Live reproduction of Phase 7 finding F10:** the baseline `npm test` run created **~45 task dirs** in the repository `workspace/` (`task_*` + `t_28b_*`, `t_a4_*`, `t_a5_*`, `t_a6_*`, `t_a7_*`, `t_a9_*`, …). The workspace was empty before the run (Phase 7 closed it at 0 entries) — tests pollute the default workspace.

## 2. Operational audit (Step 2) — can an operator answer?

| Question | Answerable? | Source |
|---|---|---|
| What is running? | Partial | `status`/`status <id>` + audit `node_started`/`node_completed` |
| What failed? | Yes | `failedNodeIds`, failure ledger, audit `node_failed` |
| Why did it fail? | Yes | failure records (`phase`+`code`+`message`), `node.error`, audit `data` |
| Which provider/model? | Partial (traces lack providerId/route) | **Gap: RunTrace has `model` but no `providerId`/`accountResourceId`** |
| Which route was selected? | Yes | `routeHistory` (RouteDecision per completed node) |
| Was retry used? | Partial | `RunTrace.retries` counts provider-level retries + fallback index combined; **not separable** |
| Was fallback used? | No | **Gap: not recorded anywhere** |
| Was recovery used? | Partial | failure records `phase: recovery` + audit `recovery_attempted`; **no run grouping** |
| Quota info available? | Partial | `quota` CLI command; **not in traces; not in status** |
| Task state survived a crash? | Yes | Phase 6/7 state + inFlight write-ahead + doctor "Task state" |
| Stale tasks? | Yes | `interruptedTaskScan` (stale `running`) |
| Orphaned records? | No | **Gap (F9): side-store files survive `clean` forever** |
| Audit chain valid? | Yes | doctor "Audit integrity" + `status <id>` reliability line |
| Workspace healthy? | Partial | hygiene stats; **no orphan/stale-tmp visibility in doctor** |
| Providers/accounts available? | Yes | `providers` + doctor provider checks (informational) |

## 3. Doctor audit (Step 3) — findings

| # | Finding | Verdict | Action |
|---|---|---|---|
| D1 | **False PASS:** corrupted `state.json` inside a task dir is invisible to doctor when a valid manifest already exists (manifest check short-circuits on `formatVersion >= 1`; `interruptedTaskScan` skips unparseable state). CLI `status` list shows "غير قابل للقراءة" but doctor says all green. | **Production defect** | Extend `taskStateCheck` to detect corrupted task state (ok=false). |
| D2 | **Orphans invisible:** side-store files (`*.audit.jsonl`, `*.memory.json`, `*.failures.json`) with no owning task dir are never reported or removed; they accumulate unboundedly (ties to F9 + Step 9). | **Production defect** | New doctor check "Orphaned records" + cleanup fix (F9). |
| D3 | Memory digests and failure-ledger integrity are not verified by doctor (only audit chains are). | Minor | Verify memory digests (capped); detect corrupt failure ledgers. |
| D4 | Stale `.tmp` orphan files (crashed atomic writes) are cleaned by `clean` but never reported by doctor. | Minor | Covered by the new "Orphaned records" check. |
| D5 | Provider checks are intentionally informational (`ok:true` with explicit `UNAVAILABLE` text); exit 0 with missing keys is the documented contract (local Phase 1 operation). Not a false PASS — the message states the state. | Confirmed by design | Keep; document contract. |
| D6 | Audit verification is bounded (newest 200) — correct. | OK | Keep. |

## 4. Status / diagnostics (Step 4) — findings

- No machine-readable output for `status`; JSON exists only for `verify`. **Add `status --json`** with a stable, versioned schema and explicit health classification.
- Health semantics to be defined: `healthy` / `degraded` / `unknown` (system level; `unavailable` is a **provider**-level state — never invented). Corrupted state, interrupted tasks, persistence warnings, orphaned records → `degraded`. Scan failure → `unknown`. **UNKNOWN is never rendered as healthy.**
- Corrupted tasks are not aggregated in the human list view. Add aggregate + action hint.
- Human list prints every task unboundedly → cap display (first 50 + "…").

## 5. Observability contract (Step 5)

Defined in the new module `src/core/ops.ts` (see report §diagnostics model):
- **Task status**: reuse `TaskState.status`; derive `stale` (running + stale inFlight), `interrupted`, `corrupted` (unreadable state.json), `active` (fresh inFlight), `unknown` (dir without state.json, `task_*` only).
- **Correlation key**: `(taskId, nodeId, timestamp)`; execution-attempt records (traces, failure records) additionally carry `runId` so retry/fallback/recovery sequences are grouped per run.
- **Provider status**: `available` / `unavailable` / `unknown` (from `healthCheck`; never invented).
- **Quota status**: `source` + remaining values, or `unknown` with nulls (never fabricated).
- No duplicated state: everything is derived from existing persisted stores and registries.

## 6. Trace quality (Step 6) — gaps + fixes

| Field | Present | Action |
|---|---|---|
| traceId/taskId/nodeId/timestamp | ✓ | keep |
| provider/model/route | model only | **add `providerId`, `accountResourceId`** |
| latency/outcome/errors/tokens/tools | ✓ | keep |
| retry vs fallback | combined `retries` | **add `fallbackUsed`; keep `retries`** |
| recovery | — | **add `recoveryAttempts`** |
| quota information | — | **add `quota` snapshot (source, remaining requests/tokens) or null — never invented** |
| run grouping | — | **add `runId`** |
| bounded | unbounded per task | **retention cap: newest 200 entries/task** (`TRACE_MAX_ENTRIES_PER_TASK`) |
| redacted | ✓ (`redactSecrets` at write) | keep |

## 7. Failure diagnosis (Step 7)

Verified diagnosable from persisted data without secrets: provider errors (`classifyError` codes), timeout/network/rate-limit, quota exhaustion (`no_route` + `quota_exhausted`), policy blocks (`approval_blocked`/`no_route`), malformed/empty responses, structured-output failures (`schema_invalid`), tool failures (`tool_denied`/`tool_unknown`/`tool_loop_bound_exceeded`), recovery exhaustion (`evaluation_failed` phase=recovery), persistence failures (`state.warnings`). Classifications preserved unchanged.

Defense-in-depth: warnings are **redacted at write time** in the executor (they were redacted only at display).

## 8. Cleanup / hygiene (Step 8)

- **F9 — orphaned side-store files: production defect (A).** `cleanStaleTasks` removes task dirs but never the owning side-store files. Fix: `clean` also removes `*.audit.jsonl` / `*.memory.json` / `*.failures.json` **only when their task dir no longer exists** (never for tasks that still exist; never arbitrary files; `.ai-os/manifest.json` and `.tmp` handled by existing rules). Dry-run reports them.
- **F10 — legacy test pollution: test-only defect (B).** Isolate the polluting suites to per-file temp roots:
  - `agents_and_cli.test.ts` (1 site), `edge_cases.test.ts` (15 sites + `join("workspace",…)`), `orchestrator_and_recovery.test.ts` (4 sites), `phase2.8a_integration.test.ts` (24), `phase2.8b_audit.test.ts` (10 + CLI2), `phase2.11_hardening.test.ts` (CLI F2/F3 → fixture cwd).
  - Verified clean already: phase2.9/2.7/3.0/3.1-3.4/4/5/6/7/R (explicit tmpdir roots or construction-only).
- Safety rules preserved: durable state never deleted accidentally; active tasks (fresh inFlight) always retained; repeated `clean` idempotent; `clean --dry-run` deletes nothing.

## 9. Bounds (Step 9)

| Store | Bound | Action |
|---|---|---|
| Traces | **unbounded per task** | cap at 200 entries/task (newest kept) — documented retention policy |
| Audit | intentionally unbounded (append-only SHA-256 chain; truncation destroys the tamper-evidence property) | **document why**; queries bounded (doctor caps verification at 200 newest) |
| Failure ledger | bounded per run (retry/recovery/tool caps); grows only with deliberate manual re-runs | document |
| Session memory | 16 entries / 8,000 chars, oldest evicted | verified, keep |
| Logs/diagnostics | CLI slices (5-20 items); doctor capped 200 | status human list gets a 50-item display cap |

## 10. Security (Step 10)

- `status --json` and all new doctor output redacted (display + write).
- Doctor/CLI never print key values (existing invariant); new checks echo no payloads.
- Warnings redacted at write time (new).

## 11. Tests (Step 11)

New `tests/phase8_observability.test.ts` covering: doctor healthy / degraded / corrupted; status healthy / degraded / JSON; stale task; interrupted task; audit corruption; persistence warning; provider unavailable; quota unknown; cleanup (+orphans); orphan detection; secret redaction; bounded diagnostic output; trace correlation (fallback/recovery/quota/runId); trace retention cap.

## 12. Backward compatibility (Step 12)

No command removal; `status`/`clean`/`doctor` text output lines preserved (additions only); exit codes unchanged; Phase 6 persistence and Phase 7 crash/recovery semantics untouched (trace/ledger/audit record *additions* only).

## Steps 13-15: independent audit, final validation, documentation

### Step 13 — independent audit (no git; re-verified against plan)

- §2 gaps: all closed — traces now carry `providerId`, `accountResourceId`, `fallbackUsed`, `recoveryAttempts`, `quota` (or null), `runId`; failure records carry `runId`; `status --json` exposes quota/health.
- §3 D1–D4: `taskStateCheck` fails on corrupted state (never hidden by manifest); new checks "Record integrity" (memory digests + failures.json parseability), "Orphaned records", "Stale temp files". D5/D6 documented as intentional.
- §4: `status --json` schema v1 (`STATUS_JSON_SCHEMA_VERSION`), single-task + list modes, honest health line in human mode, corrupted aggregate in reasons, 50-task display cap (`STATUS_JSON_MAX_TASKS`).
- §5: `ops.ts` — derived-only views; unknown quota = null; scan failure = `unknown`, never healthy.
- §6: trace retention capped at newest 200/task, applied atomically; audit intentionally unbounded (documented).
- §7: failure classifications preserved; warnings redacted at write time.
- §8: F9 orphaned side-store cleanup (dry-run honored; live-task records never deleted); F10 all polluting suites isolated, full suite leaves workspace with only `.ai-os`.
- §10: status JSON and doctor output redacted; no key values echoed.
- §12: no command removed; exit codes unchanged; text lines additive only.

### Step 14 — final validation (three full-suite runs)

| Run | Result |
|---|---|
| baseline (Step 1) | 742/742 |
| after Phase 8 implementation (`p8_step68b_test.log`, `p8_f10_test.log`) | 742/742 ×2 |
| final (`p8_full1.log` = 773/773, `p8_full2.log` = 774/774) | **774/774 pass, 0 fail** |

`npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (honest skip) — after the final change too. Workspace after final run: only `.ai-os`.

### Step 15 — exit gate

**Phase 8 exit gate: COMPLETE — VERIFIED.**
- 774/774 tests pass (742 baseline + 32 new Phase 8 tests, 0 regression).
- All operational gates green: doctor, secrets, integration (honest skip).
- The two production defects (D1 false-PASS on corrupted state, F9 orphaned records) are fixed with tests.
- Documented limitations (accepted): audit chains intentionally unbounded (truncation would destroy SHA-256 tamper-evidence; verification is capped at newest 200); provider checks are informational by design (D5); human status count includes non-task dirs (pre-existing readdir behavior; JSON uses the authoritative task set).

Status records appended below as steps complete.
