# AI OS — Desktop Application Architecture

Status: IMPLEMENTED (decided 2026-08-02, verified by build + tests)
Product: AI OS Desktop — a new product requirement ON TOP of the approved Core
(FINAL CORE RELEASE CANDIDATE APPROVED — 2026-08-02). No Core modifications made.

---

## 1. Stack Decision

**Chosen: Electron (v43.2.0, bundled Node.js 24.18.0).**

Decision matrix (evaluated against the existing TypeScript + Node 24 + Windows
codebase):

| Criterion | Electron | Tauri | Plain web (localhost + browser) |
|---|---|---|---|
| Node.js/Core integration | Direct — same runtime family; bundled Node **24.18.0** executes the Core's TypeScript via type-stripping, verified: `createPhase1System` imported from Electron's node | Needs Rust toolchain + WebView2; Core would run in a sidecar anyway | No desktop shell, no window, no installer |
| Filesystem / workspace access | Full (main process) | Via Rust side (extra layer) | Restricted by browser security |
| Packaging (Windows) | Mature (electron-builder/forge) | Mature but Rust-heavy | N/A |
| IPC safety | contextIsolation + sandbox + explicit contextBridge — exactly the required model | Equivalent possible, more plumbing | N/A |
| Memory footprint | Higher (~150-250 MB) | Lower | N/A |
| Dev complexity | Low; no build step — Core .ts runs as-is | Rust + build toolchain | Medium (no shell) |
| Long-term maintainability | High, standard | Good, Rust skills required | Poor for a desktop product |
| Verified in this environment | **YES — installed, binary runs, TS import verified** | Rust toolchain not available; not verifiable | Not a desktop app |

Tauri was rejected because the Rust toolchain is not present in this environment
(not verifiable, violates "do not choose based on popularity" honesty), and Electron
requires zero new tooling: the Core's TypeScript executes directly on Electron's
bundled Node 24.18 (`ELECTRON_RUN_AS_NODE` probe: `import('src/core/system.ts')`
→ `function`). No `tsc`, no esbuild, no transpilation, no new runtime dependencies
beyond Electron itself.

## 2. Integration Boundary (derived from the repository)

Repository audit results that define the boundary (all verified in source):

- **System composition**: `createPhase1System()` / `createPhase2System()` /
  `createPhase2SystemWithAccounts(root, {accountGate, extraAccounts, oauthAccounts})`
  return `{ providers, policyEngine, router, stateStore, traceStore, auditTrail,
  sessionMemory, failureLedger, intake, difficulty, orchestrator, executor, writer,
  executive, master, providerRegistry, modelRegistry, accountRegistry, quotaManager }`
  (`src/core/system.ts`).
- **Task execution API**: `system.master.executeMission(IntakeAnswers)` →
  `{ intake, execution?: { state, report }, formattedStatus }`; intake guidance via
  `system.intake.createMission({ objective })` → `{ complete, questions, mission }`
  (`src/cli/index.ts` task command proves the usage).
- **Authoritative state**: `system.stateStore.{loadState,loadPlan,exists}`; status
  derivation via `ops.ts` (`statusReport(root, providers)` →
  `WorkspaceStatusReport` incl. health, tasks, providers, quota views;
  `deriveTaskStatus`, `providerStatusViews`, `quotaStatusView`).
- **Registry surface**: `providerRegistry`, `modelRegistry.getAll()`,
  `accountRegistry` (enabled/credential presence, names only), `policyEngine`.
- **Side stores**: `auditTrail.read/verify/readRaw`, `sessionMemory.read/verify/
  digest`, `failureLedger.listAll/read/isCorrupt`.
- **Doctor**: `runDoctor(root, {strict})` → `DoctorCheck[]` (PASS/WARN/FAIL/SKIP
  semantics live in `renderDoctor`).
- **Streaming**: the executor internally uses `provider.stream(request, onEvent)`
  when `preferStreaming` (executor.ts:370) — streaming stays inside the Core; the
  desktop layer never re-implements it. Task-level progress is read from the
  authoritative state + trace/audit tail.
- **Cancellation**: request-level `AbortSignal` exists on `CompletionRequest`
  (provider layer, used by `liveVerify` timeouts); **no task-level cancellation API**
  exists in the Core. The desktop app does NOT invent one (no unsafe semantics,
  no process killing); cancellation is documented as unsupported.
- **Security boundary** (unmodified): credentials live only in environment /
  SecretStore (DPAPI/memory); `redactSecrets` applied at every Core store and error
  path. The desktop layer must never extract a raw credential.

**Derived boundary:**

```
Renderer (untrusted; sandbox:true, contextIsolation:true, nodeIntegration:false)
   │  window.aios.* (contextBridge — explicit, frozen, validated method map)
   ▼
Electron main process  =  Desktop Application Layer
   │  ipcMain.handle registry → per-channel input validation → typed dispatch
   ▼
Desktop Service Layer (pure module, headless-testable: desktop/service/appService.ts)
   │
   ▼
AI OS Core (src/core, src/providers — authoritative, unmodified)
```

No UI code imports any Core module. The renderer can only reach Core through the
explicit `window.aios` surface, which is itself the only thing the preload exposes.
The service layer is a pure module (no Electron imports) so the entire application
logic is testable with plain `node --test`, and the IPC request/response pipeline is
a pure function (`ipc/handlers.ts`) so validation and error classification are also
testable headlessly.

## 3. IPC Model

- Transport: `ipcRenderer.invoke(channel, params)` ↔ `ipcMain.handle` (Electron IPC,
  one round-trip per operation; no generic `send` channels for renderer-initiated
  writes).
- Every operation has: explicit name, input schema (validators), typed output
  (contracts), error classification (structured `AppError`), bounded behavior.
- Input validation rejects unknown fields, wrong types, oversized strings, and
  non-object params before dispatch.
- Output sanitization: the service layer returns only pre-shaped views; secret
  values never enter view models (provider screens show presence/absence, never the
  key; quota shows UNKNOWN, never fabricated values).

## 4. Security Model

- Renderer is untrusted: `sandbox: true`, `contextIsolation: true`,
  `nodeIntegration: false`, `webSecurity: true`; no remote content (local file only),
  `webview` disabled.
- Preload exposes exactly one frozen object with an allowlist of methods; no
  generic `send`/`invoke` passthrough; no fs, no child_process, no shell anywhere in
  the renderer path.
- The service layer never returns: API keys, OAuth tokens, refresh tokens, DPAPI
  contents, authorization headers, raw provider error bodies. Error messages pass
  through `redactSecrets` at the Core boundary and again at the service layer
  (defense in depth).
- No arbitrary provider requests can be constructed from renderer input: task
  execution accepts only the mission fields the Core's intake supports, routed
  entirely through `master.executeMission` (Core-owned routing/quota/retry).
- Every IPC operation is bounded: tasks list capped (`STATUS_JSON_MAX_TASKS`),
  audit/memory/failures reads bounded, no unbounded listing.

## 5. UI Structure

Single-window application, vanilla HTML/CSS/JS (no framework, no bundler — matches
the zero-build repository). Screens (spec §5):

1. Dashboard — statusReport health, provider availability, accounts, quota views,
   recent tasks, warnings (interrupted/corrupted/orphaned/stale) — real Core data.
2. Tasks — bounded list of task dirs with derived statuses; detail view with state,
   plan, trace tail, audit tail.
3. New Task — objective + supported intake fields (success criteria, context,
   constraints, quality target, collaboration/approval), intake validation before
   submission.
4. Providers — providerStatusViews + account state + policies; no keys.
5. Models — modelRegistry catalog (provider, context, capabilities, policy status).
6. Quota — quotaStatusView per provider/account; UNKNOWN displayed as UNKNOWN.
7. Activity / Audit — audit entries + integrity (VALID/INVALID/UNAVAILABLE via
   auditTrail.verify), read-only.
8. Memory — sessionMemory entries + digest + integrity.
9. Failures — failureLedger.listAll + per-task records.
10. Doctor — runDoctor results mapped to PASS/WARN/FAIL/SKIP, runnable from UI.
11. Settings — only Core-backed settings: workspace root display, phase mode,
    UI preferences (language/theme), refresh interval; anything else disabled with
    "not supported by Core".

Streaming display: node progress shown from authoritative state changes; the
executor's internal streaming remains Core-owned (spec §9 satisfied without a second
streaming system).

## 6. Cancellation

Not supported at task level by the Core (request-level AbortSignal exists for
provider calls only). The desktop app exposes no cancel control; the limitation is
documented in the UI and in this document. No arbitrary process termination is ever
used as a substitute.

## 7. Testing

- Service layer tests (headless, `node --test`): startup/status, task creation
  (complete + ambiguous intake), task execution (mock providers), task failure
  (unavailable provider), streaming content (mock provider stream path), provider/
  model/quota/audit/memory/failure views, doctor mapping, redaction.
- IPC layer tests: validation rejection (unknown field, wrong type, oversize, non-
  object), error classification, allowed operations, sanitized outputs (no secrets),
  malformed params, unavailable provider, corrupted state.
- Security tests: API keys never reach views; secret-shaped error messages are
  redacted; no arbitrary fs/shell operations exist in the IPC surface; arbitrary
  provider requests are impossible (rejected/absent).
- Existing Core tests remain untouched and green.

## 8. Packaging

- Development: `npm run desktop:dev` (electron .) — no build step.
- Production (documented, this environment): electron-builder NSIS target for a
  Windows installer; backend needs no bundling (Core .ts runs as-is on Electron's
  Node). Secrets are never packaged; configuration stays in `.env`/SecretStore.
- Clean shutdown: `before-quit` closes the window; no background processes.

## 9. Limitations (accepted)

- Live provider verification remains UNVERIFIED (no credentials on this machine) —
  the desktop UI honestly shows provider availability per Core health checks.
- Task-level cancellation unsupported (Core limitation).
- Streaming is displayed as task progress from authoritative Core state, not as
  token-level text streaming (the Core does not publish incremental text events to
  consumers).
- UI language: Arabic-first (matching Core's CLI UX).

## 10. Future Extensions (documented only, not built)

- Task cancellation (requires a Core API addition — documented dependency).
- Token-level streaming events (requires Core event emission — documented
  dependency).
- Auto-refresh subscriptions via a Core event bus instead of bounded polling.
- Packaging with electron-builder when an installer is requested.
