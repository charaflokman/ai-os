# AI OS — Desktop Application Plan

## 1. Goal
Deliver the AI OS Desktop: a Windows desktop presentation/interaction layer over the **approved AI OS Core** (`src/core`, `src/providers`). The Core remains the single source of truth — the desktop app must not rebuild, duplicate, or shadow Core logic; it may only present Core data and trigger Core operations.

## 2. Scope
**In scope**
- Electron shell (main + preload + renderer), two-tier (no sidecar).
- Headless service layer (`DesktopService`) that consumes only Core APIs.
- 13 IPC operations with validation, typed views, and error classification.
- 11 renderer screens, Arabic RTL, strict CSP, no `innerHTML`.
- Headless test suites (service, IPC, security) runnable via `node --test` without Electron.
- Packaging story for a local Windows build.

**Out of scope** (accepted limitations)
- No new Core capabilities: no task-level cancellation (Core has none), no streaming UI (Core-owned), no new providers, no approval-flow UI beyond surfacing Core state.
- No online/auto-update; no signed installers.
- No accounts editing UI (credentials stay in `private/` handled by Core/CLI).

## 3. Constraints
- Sandboxed renderer: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webviewTag: false`, CSP `default-src 'self'` (no remote code, no network from renderer).
- Renderer gets only the `window.aios` frozen API (allowlist; no generic `invoke` passthrough).
- No secrets in views; error redaction defense-in-depth; `UNKNOWN` stays `UNKNOWN` (no fabricated data).
- Preload must be **CommonJS** (sandbox requirement) — implemented as `desktop/preload.cjs`.
- Electron (v43.2.0) is the only new dependency (devDependency).
- Existing Core + CLI behavior must not change; Core suite must stay green (885/885).

## 4. Work Breakdown
1. Repository audit: CLI entry points, system factory, side stores, status report, doctor, streaming/cancellation reality.
2. Architecture decision & `docs/desktop-architecture.md`.
3. IPC contract + validation (`desktop/ipc/contracts.ts`, `desktop/ipc/validate.ts`).
4. Service layer (`desktop/service/appService.ts`) + dispatch (`desktop/ipc/handlers.ts`).
5. Electron shell (`desktop/main.ts`, `desktop/preload.cjs`) + renderer (`index.html`, `styles.css`, `app.js`).
6. Headless tests (`service.test.ts`, `ipc.test.ts`, `security.test.ts`).
7. `package.json` wiring (`main`, `desktop:dev`, `desktop:smoke`, `test:desktop`).
8. Smoke test (`electron . --smoke`), full Core regression gate, docs (`desktop-report.md`).

## 5. Definition of Done
- All desktop tests pass headlessly; Core suite remains 885/885.
- Electron launches, renderer loads, IPC surface is present (smoke mode auto-quits).
- No secret material reachable from any view or error.
- Plan + report documents exist; report states honest verdict with accepted limitations.
