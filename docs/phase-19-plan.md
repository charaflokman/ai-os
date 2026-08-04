# Phase 19 — Desktop UX Hardening & Agent Foundation (Roadmap 3.1 + 3.2)

Status: COMPLETE
Date: 2026-08-03

## 1. Mission

Deliver the first two phases of the Phase 3 evolution roadmap against the release-candidate
desktop app: **3.1 — UI/UX Hardening & Mode System** (desktop renderer) and **3.2 — Agent
Foundation** (Core). Everything is additive; existing gate baselines must stay green.

Exit criteria (must all hold):

1. `npm test` — 906/906 pass, 0 fail, 0 skipped, 0 todo (Core regression, incl. new agent-foundation suite).
2. `npm run doctor` — exit 0, all checks OK.
3. `npm run check:secrets` — exit 0.
4. `npm run test:desktop` — 128/128 pass (extended with new renderer tests).
5. Renderer static integrity tests still pass (window.aios only, no fetch/require/fs,
   textContent only, every `t()` resolves, locale parity exact, screen registry pinned).
6. No TODO/FIXME/HACK left behind in changed files.

## 2. Scope

### 3.1 — Desktop renderer hardening (desktop/renderer/*)

- Fix the double-encoded mojibake in `app-main.js` (36 sequences: `â€"` em-dash ×19,
  `â€¦` ellipsis ×7, `Â·` middle-dot ×10) to proper UTF-8.
- Unify error-code mapping on the IPC 18-code set: replace the 12 legacy renderer-only
  names (AUTH_ERROR/MALFORMED_RESPONSE/UNKNOWN_ERROR) with the backend
  `ErrorCode` values (contracts.ts), honest tone map for all 18, and add the 8 missing
  locale keys (`error.validation_failed`, `error.not_found`, `error.corrupted`,
  `error.task_busy`, `error.auth`, `error.malformed`, `error.unsupported`, `error.internal`)
  to all 5 locales, removing the 3 legacy keys.
- Normal / Developer mode system (additive, screen registry unchanged):
  - `router.js`: `MODES`, `DEFAULT_MODE="normal"`, `SCREEN_MODES`, `screenMode`,
    `screensForMode`, `canShow`, `isMode`. Normal = dashboard/tasks/agents/command/settings;
    everything else developer-only.
  - `index.html`: new `#tb-mode` topbar button.
  - `app-main.js`: `STORAGE_MODE`, `mode` state, `setMode` (persist + rebuild nav + guard
    current screen + palette refresh), mode action in the palette, Ctrl+Shift+M shortcut,
    settings row with a mode select, `updateModeButton` with icon/title/aria.
  - `styles.css`: `html[data-mode="developer"] #tb-mode` accent highlight, inline select style.
- Premium design/motion pass (transform/opacity only, ≤300 ms, prefers-reduced-motion
  honored — already global): screen-in adds a 4 px rise, stat cards lift on hover,
  ok dot gets a soft success pulse, `.spin` remains a plain spinner.
- RTL / i18n hardening: remove the hardcoded strings `" GB"` → `common.unit.gb`,
  `" req"` → `common.unit.req`, `t("common.task") + " ID"` → `tasks.id`; `setLanguage`
  also refreshes the mode button.
- Tests: `renderer.test.ts` extended with mode-filtering, 18-code mapping/no-legacy-code,
  and mojibake-absence checks. Locale parity stays exact.

### 3.2 — Agent Foundation (src/core)

- `src/core/agentRegistry.ts` (new, additive): `AgentDefinition` schema (id, role, kind,
  capabilities, requiredModelCapabilities, toolAllowlist, permissions, defaultModelHint),
  an `AgentRegistry` (register/list/get/findByCapability, defensive copies, fail-closed
  validation), and `createDefaultAgentRegistry()` registering exactly the real agents from
  `planner.ts` `assignedTo` values.
- `agentPlanView(plan)` — deterministic projection of a persisted `WorkflowPlan` into
  node → agent edges using registry definitions; no new IPC surface.
- Wire into `system.ts` composition additively; `agents.monitor` untouched.
- Tests: `tests/phase19_agent_foundation.test.ts`.

## 3. Baseline (recorded 2026-08-03 before any change)

| Check | Result |
|---|---|
| `npm test` | **897/897 pass, 209 suites** (0 fail/skip/todo) |
| `npm run doctor` | 28/28 OK, exit 0 |
| `npm run check:secrets` | PASS |
| `npm run test:desktop` | 125/125 pass, 28 suites |
| Packaged build | `dist/AI-OS-Desktop-win32-x64/` fresh (2026-08-03 02:07) |

## 4. Continuation Rule

On completion: re-run all gates, self-audit the diff, write `docs/phase-19-report.md`
in the mandated report format, and stop for the next prompt (roadmap 3.3+3.4).

## 5. Completion Record

All scope delivered; exit criteria verified 2026-08-03:

| Check | Result |
|---|---|
| `npm test` | **906/906 pass, 209 suites** (0 fail/skip/todo; 897 baseline + 9 new) |
| `npm run doctor` | exit 0, all checks OK |
| `npm run check:secrets` | PASS (doctor --strict) |
| `npm run test:desktop` | **128/128 pass, 28 suites** (125 baseline + 3 new) |
| Renderer static integrity | all pass (locale parity exact at 489 keys ×5) |
| TODO/FIXME/HACK scan (changed files) | 0 |
| Report | `docs/phase-19-report.md` |
