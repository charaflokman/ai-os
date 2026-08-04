# Phase 19 — Desktop UX Hardening & Agent Foundation (Report)

Status: COMPLETE
Date: 2026-08-03
Scope: Roadmap 3.1 (desktop renderer hardening + mode system) and 3.2 (Core Agent
Foundation), both additive against the release-candidate desktop app and Core.

---

## 1. Executive Verdict

Both phases shipped and all gates stay green: **`npm test` 906/906**, **`npm run
doctor` exit 0**, **`npm run check:secrets` PASS**, **`npm run test:desktop`
128/128**. The renderer is mojibake-free (36 double-encoded sequences fixed and
regression-scanned), the error classification now mirrors the Core IPC 18-code set
with honest tones, a Normal/Developer mode system was added without touching the
15-screen registry, and the Core gained a real Agent Registry that registers exactly
the agents the planner actually uses. No security/correctness regressions; all changes
are additive with test coverage on both sides.

## 2. Baseline (recorded 2026-08-03 before any change)

| Check | Result |
|---|---|
| `npm test` | 897/897 pass, 209 suites (0 fail/skip/todo) |
| `npm run doctor` | exit 0, all checks OK |
| `npm run check:secrets` | PASS |
| `npm run test:desktop` | 125/125 pass, 28 suites |

## 3. Phase 3.1 — Desktop renderer hardening (delivered)

### 3.1.1 Mojibake fix (36 sequences)

- `desktop/renderer/app-main.js` contained double-encoded UTF-8: em-dash
  `â€"` ×19, ellipsis `â€¦` ×7, middle-dot `Â·` ×10 — all fixed to proper
  `—` / `…` / `·` via a byte-correct UTF-8 rewrite.
- A static scan of every renderer source (`.js`/`.css`/`.html`, incl. `lib/*`
  and `locales/*`) now reports **0** occurrences; regression-covered by
  `renderer.test.ts` "contains no double-encoded mojibake sequences".

### 3.1.2 Error-code unification (renderer ↔ Core IPC)

- `ERROR_KINDS` in `app-main.js` now maps the full backend 18-code `ErrorCode`
  union from `desktop/ipc/contracts.ts` (VALIDATION_FAILED, NOT_FOUND,
  CORRUPTED, TASK_BUSY, AUTH, RATE_LIMIT, TIMEOUT, NETWORK_ERROR,
  PROVIDER_ERROR, QUOTA_EXHAUSTED, POLICY_BLOCK, MODEL_UNAVAILABLE,
  INVALID_REQUEST, MALFORMED, CONTEXT_TOO_LARGE, UNSUPPORTED, INTERNAL,
  UNKNOWN) to an honest tone ("bad"/"warn") and a `error.<code>` label key.
- The 3 legacy renderer-only names (AUTH_ERROR / MALFORMED_RESPONSE /
  UNKNOWN_ERROR) are gone; fallback code is `"UNKNOWN"`.
- Locales ×5 updated: 8 keys added (`error.validation_failed`, `error.not_found`,
  `error.corrupted`, `error.task_busy`, `error.auth`, `error.malformed`,
  `error.unsupported`, `error.internal`), 3 legacy keys removed → exact parity at
  **489 keys ×5** (renderer test asserts equality).
- Regression: "renderer maps every backend error code" test iterates all 18 codes,
  asserts each exists in `ERROR_KINDS`, each has a locale label, and the three
  legacy keys are absent.

### 3.1.3 Normal / Developer mode system

- `desktop/renderer/lib/router.js`: `MODES` (`normal`/`developer`),
  `DEFAULT_MODE="normal"`, `SCREEN_MODES` (Normal = dashboard/tasks/agents/
  command/settings; Developer = all 15), plus `screenMode`, `screensForMode`,
  `canShow`, `isMode`. Screen registry and groups are unchanged (additive).
- `index.html`: new `#tb-mode` topbar button between palette and theme.
- `app-main.js`: `mode` state persisted under `aios-mode`; `setMode` persists,
  sets `data-mode`, rebuilds the nav, guards the current screen (falls back to
  dashboard if now hidden), refreshes the palette and the mode button;
  `updateModeButton` swaps icon/title/aria (`mode.toDeveloper`/`mode.toNormal`).
  Palette gained an `action-mode` entry; **Ctrl+Shift+M** toggles alongside
  Ctrl+K; `setLanguage` refreshes the mode button too.
- `styles.css`: `html[data-mode="developer"] #tb-mode` accent highlight +
  `.tb-select-inline` for the settings row select.
- Locale keys: `mode.toDeveloper`, `mode.toNormal`, `mode.normal`,
  `mode.developer`, `settings.mode` ×5.
- Test: "mode filtering is additive" builds navs for both modes and asserts the
  normal-mode screen list is exactly the allowed subset (uses a VM-realm
  `JSON.parse(JSON.stringify(...))` workaround for `deepStrictEqual` array
  prototype mismatch).

### 3.1.4 Design / motion pass

- Screen-in: 180 ms ease, adds a 4 px rise (translateY → 0).
- Stat cards: hover lift + `--shadow-2`; ok-dot: soft `success-pulse` loop;
  `.spin` stays a plain spinner (redundant duplicate rule removed).
- Braces verified balanced (291/291) after the edit.

### 3.1.5 RTL / hardcoded strings

- Hardcoded `" GB"`, `" req"`, and `t("common.task") + " ID"` replaced with
  `common.unit.gb`, `common.unit.req`, and `tasks.id` (all 5 locales). All UI
  text now goes through `t()`.

## 4. Phase 3.2 — Agent Foundation (delivered)

### 4.1 `src/core/agentRegistry.ts` (new)

- `AgentKind`: `"llm" | "deterministic_service" | "hybrid" | "human_gate"`.
- `AgentDefinition` schema: `id`, `role`, `kind`, `capabilities`,
  `requiredModelCapabilities`, `toolAllowlist`, `permissions`,
  `defaultModelHint`.
- `AgentRegistry`: fail-closed `register` (rejects duplicate ids, invalid/empty
  ids, undefined), atomic `registerMany`, `get`/`list` return **defensive
  copies**, `has`, `findByCapability`, `resolve` (unknown id → safe no-op
  fallback), `size`. Errors use the Arabic message style consistent with the
  Core.
- `createDefaultAgentRegistry()` registers exactly the 8 agents the planner
  actually assigns, with truthful kinds:
  task_workflow_orchestrator=deterministic_service, research_agent=llm,
  implementation_agent=llm, verification_service=deterministic_service,
  natural_writing_editorial_agent=llm, approval_agent=human_gate,
  evaluator=hybrid, results_reporter=hybrid.
- `agentPlanView(plan, registry)` projects a persisted `WorkflowPlan` into
  `AgentPlanNodeView[]` (nodeId, kind, title, status, agentId, agentRole,
  agentKind, dependsOn, expectedTokens, requiresApproval), defensive on
  null/malformed plans (returns `[]`). No new IPC surface.

### 4.2 `src/core/system.ts` (additive)

- `buildCore` now constructs `createDefaultAgentRegistry()` and returns
  `agents` + `agentPlanView` alongside the existing surface. `agents.monitor`
  and the IPC op list are untouched.

### 4.3 Tests (`tests/phase19_agent_foundation.test.ts`, 9 tests)

- fail-closed registration, atomic `registerMany`, defensive copies,
  lookup/capability search, exact 8-agent default registry (no phantom
  inventory), deterministic `agentPlanView` node→agent edges for a real
  writing plan, every `assignedTo` across 5 objective shapes resolves in the
  registry, `system.agents`/`system.agentPlanView` exposed additively,
  malformed-plan defensiveness.

## 5. Test results (exact, on this machine)

| Check | Result |
|---|---|
| `npm test` | **906/906 pass, 209 suites** (0 fail/skip/todo; 897 + 9 new) |
| `npm run doctor` | exit 0, all checks OK |
| `npm run check:secrets` (doctor --strict) | PASS |
| `npm run test:desktop` | **128/128 pass, 28 suites** (125 + 3 new) |
| Renderer locale parity | exact at 489 keys × 5 locales |
| TODO/FIXME/HACK scan (all changed files) | 0 |

## 6. Self-audit

- **Additivity**: the 15-screen registry deep-equal test is untouched and still
  passes; mode filtering is a separate assertion. `system.ts` changes are a
  superset; IPC surface unchanged.
- **No invented inventory**: default registry ids come from `planner.ts`
  `assignedTo`; a test asserts exact equality with the real planner set.
- **No UI text leaks**: all new visible strings use `t()`; parity test passes.
- **No mojibake regressions**: full renderer scan reports 0.
- **Honesty**: no live provider claims introduced; no credential material
  touched; error tones are mapping-only.

## 7. Accepted Limitations

- Mode system is renderer-only for now (no per-screen Core toggle); persisted
  locally in `localStorage` under `aios-mode`.
- `agentPlanView` returns node→agent edges only; it does not yet drive
  execution (that is the roadmap 3.3/3.4 continuation).
- Unicode fix was applied to `app-main.js` only by necessity of the defect;
  the scan confirms `styles.css`, `index.html`, `lib/*`, and `locales/*` were
  already clean.

## 8. Continuation

Per the phase-19 plan, work stops here. Next prompt is roadmap **3.3 + 3.4**
(`docs/phase-20-plan.md` to be authored then), building on the registry from 3.2.
