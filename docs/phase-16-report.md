# Phase 16 — Unified Accounts & Identity (Report)

## Summary

Built an opt-in unified account layer + Google identity for the AI OS app:

- **Accounts** (`src/core/accountManager.ts`): register/disable/enable/unregister
  extra API-key accounts (multi-account official providers only), persisted at
  `.ai-os/accounts.json` with **env NAMES only — values never enter the module**.
- **Router gate** (`src/core/router.ts`): optional `accountGate` filters
  candidates and fallbacks; disabled/missing-credential accounts are never
  usable routes. Default systems unchanged (`accountGate` off).
- **System wiring** (`src/core/system.ts`): new
  `createPhase2SystemWithAccounts(root, { accountGate, extraAccounts })`;
  base `createPhase2System` untouched (39 call sites intact).
- **Identity** (`src/core/identity.ts`): Google OAuth2 Code+PKCE (S256) over
  loopback 127.0.0.1; access token memory-only; refresh token persisted via
  Windows DPAPI (CurrentUser, stdin/stdout pipes) when available, else
  session-only — never plaintext, never a fake secure claim.
- **Pricing** (`src/core/pricing.ts`): honest tiers; mocks never FREE.
- **CLI**: `login`, `logout`, `identity`, `accounts`, `models --pricing`;
  phase2 CLI builds with registered accounts + gate.

## Provider / Auth matrix (official mechanisms only)

| Provider | Auth method | Official | Multiple accounts | Free models | Live verified |
| --- | --- | --- | --- | --- | --- |
| Gemini (google_gemini) | API key | yes | yes | gemini-2.5-flash, gemini-2.0-flash (free tier, rate-limited) | **no** |
| OpenAI | API key | yes | yes | none (paid) | **no** |
| Anthropic | API key | yes | yes | none (paid) | **no** |
| OpenRouter | API key | yes | yes | none confirmed (UNKNOWN) | **no** |
| Ollama (local) | local daemon, no key | yes (local) | no | local (own machine) | **no** (daemon offline) |
| Mock providers | mock | no | — | never free (UNKNOWN) | n/a |
| Google identity (app login) | OAuth2 PKCE (this app only) | yes | no | — | **no** (unit-tested only) |

## Environment variables (deliverable A — current state)

| Variable | Purpose | Provider | Required/Optional | Where read | Secret | Status |
| --- | --- | --- | --- | --- | --- | --- |
| `GEMINI_API_KEY` | AI API credential | Gemini | optional (absent = UNAVAILABLE) | `src/providers/gemini/geminiFactory.ts:7,58`, `src/core/doctor.ts:311` | yes | **NOT SET** |
| `OPENAI_API_KEY` | AI API credential | OpenAI | optional (absent = UNAVAILABLE) | `src/providers/openai/openaiFactory.ts` | yes | **NOT SET** |
| `ANTHROPIC_API_KEY` | AI API credential | Anthropic | optional (absent = UNAVAILABLE) | `src/providers/anthropic/anthropicFactory.ts` | yes | **NOT SET** |
| `OPENROUTER_API_KEY` | AI API credential | OpenRouter | optional (absent = UNAVAILABLE) | `src/providers/openrouter/openrouterFactory.ts` | yes | **NOT SET** |
| `GOOGLE_API_KEY` | recognized allow-list name (not consumed by any factory) | Google (unused) | optional | `src/core/credentialResolver.ts` KNOWN_CREDENTIAL_ENV_NAMES | yes | **NOT SET** |
| `GITHUB_TOKEN` | recognized allow-list name (not consumed) | GitHub (unused) | optional | `src/core/credentialResolver.ts` KNOWN_CREDENTIAL_ENV_NAMES | yes | **NOT SET** |
| `GOOGLE_OAUTH_CLIENT_ID` | OAuth client ID for app login (identity, not an AI key) | Google Identity | required for `login` only | `src/core/identity.ts:225,320` | no (public ID) | **NOT SET** |
| `GOOGLE_OAUTH_CLIENT_SECRET` | OAuth client secret (unneeded with PKCE; read if set) | Google Identity | optional (PKCE flow) | `src/core/identity.ts:321,359,362` | yes | **NOT SET** |
| *(none)* | Ollama uses a local daemon, no env var | Ollama | — | `src/providers/local/ollamaModels.ts` (no `process.env`) | — | — |

No `.env` file ships values; `.env.example` lists these names blank. All checks
above print SET/NOT SET only — values are never printed.

## Independent audit (N)

1. **Secret leakage in code/logs/CLI/tests** — none: grep over new files shows
   only env NAMES and statuses printed; error paths go through `redactSecrets`;
   tests use fake tokens only; identity.json holds non-secret fields
   (sub/email/name/loggedInAt); DPAPI files hold base64-encoded protected
   blobs (encryption is DPAPI, base64 is transport only).
2. **Plaintext persistence** — none: refresh token → DPAPI only; MemorySecretStore
   is in-process and documented non-persistent; accounts.json never contains
   values.
3. **Identity confusion** — none: `OFFICIAL_AUTH_FACTS["google-identity"]` is
   kind `oauth` and is never registered as a router account; Google tokens are
   never sent to AI providers and AI keys never touch the identity store.
4. **Fake-free** — none: mocks → UNKNOWN; OpenRouter → UNKNOWN; Gemini Flash →
   free_tier with note; OpenAI/Anthropic → paid.
5. **Disabled accounts** — triple-guarded: registry `enabled` (existing policy
   engine + provider-level guards) and, where wired, the router gate.
6. **Fallback integrity** — gate applies in `fallbackRoutes` too (covered by a
   dedicated test: a credential-less base account is neither a fallback nor a
   legal candidate when the gate is wired).
7. **Git exposure** — FOUND AND FIXED: `.ai-os/` (identity.json, accounts.json,
   secretstore/*.bin) was NOT in `.gitignore`; added `.ai-os/`.
8. **Behavioral change risk** — nil by construction: gate is opt-in; factories
   gained optional params; `createPhase2System`/`createPhase1System`
   signatures unchanged.
9. **Extra-account views** — FOUND AND FIXED THIS SESSION: `viewsForProvider`
   computed `credentialPresent`/`health` for extra accounts against the BASE
   env name instead of the account's own `<BASE>_API_KEY_<SUFFIX>` env (a
   registered account with a present key showed `unavailable`). Fixed by
   passing the registration's env name into `viewFor`; covered by the new
   "viewsForProvider classifies health" test.

## This session's delta (5 new tests + 1 fix)

- New test: fallback gate excludes credential-less accounts.
- New test: Google login never creates/alters AI accounts; identity facts
  remain strictly separate; status JSON contains no token fields.
- New test: session state machine `none → active → refreshable → expired`
  (bare client, in-memory tokens, store-backed refresh, empty store).
- New test: malformed token response (no `access_token`) → `OAuthFlowError`.
- New test: `viewsForProvider` health/pricing classification incl. disable.
- Fix: `accountManager.viewsForProvider` env-name override (see audit item 9).
- CLI smoke (no secrets): `identity`, `accounts list --phase2`,
  `register/disable/unregister` all correct exit codes and Arabic output;
  test `.ai-os` debris created in repo root during smoke test was removed.

## Regression

| Check | Result |
| --- | --- |
| `npm test` | **848/848 pass, 0 fail, 0 skipped, 206 suites** (baseline 843 + 5 new this session) |
| `npm run doctor` | exit 0, all checks OK |
| `npm run check:secrets` | exit 0, no secrets |
| `npm run test:integration` | 5 suites **SKIP** (no API keys; SKIP is not PASS — honest) |

## Exit gate — answers

1. **Env vars actually required**: none to run (phase1 works with no keys).
   `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
   `OPENROUTER_API_KEY` enable their providers (absence = UNAVAILABLE, never
   broken). `GOOGLE_OAUTH_CLIENT_ID` (and optionally
   `GOOGLE_OAUTH_CLIENT_SECRET`) are required for `login` only.
   `GOOGLE_API_KEY`/`GITHUB_TOKEN` are recognized allow-list names, not
   required. Ollama needs no key.
2. **Google Login method**: OAuth 2.0 Authorization Code with PKCE (S256),
   loopback redirect `http://127.0.0.1:<port>/`, `access_type=offline`,
   `prompt=consent`, scope `openid email profile`; refresh token persisted via
   Windows DPAPI only (memory-only fallback, documented).
3. **Supported providers**: gemini, openai, anthropic, openrouter (API key,
   multi-account), local Ollama, mock providers; google-identity is an app
   login only, not an AI provider.
4. **Auth methods per provider**: gemini/openai/anthropic/openrouter = official
   API key; Ollama = local daemon; google-identity = official OAuth (app only);
   mocks = mock (never usable for production).
5. **Actually-free models**: gemini-2.5-flash and gemini-2.0-flash on Google's
   official free tier (rate-limited) — **classification only, NOT live-verified**.
   Everything else is paid/local/unknown; mocks are never free.
6. **What was tested**: 24 tests (PKCE validity, state mismatch, token
   failure, login/no-client-id, refresh from store, logout revoke+delete,
   non-secret identity.json, register/duplicate/unsupported/invalid,
   disable→gate, env-only persistence file check, applyEnabled on a real
   registry, memory+dpapi secret stores incl. runner-failure, system wiring
   with gate, pricing honesty, official facts, fallback-gate exclusion,
   identity/AI-account separation, session state machine, malformed token
   response, view health classification) + full regression 824.
7. **Remains UNVERIFIED**: real Google login through a browser (loopback
   exercised only via injected callbacks), real DPAPI child-process roundtrip
   (runner tested via injection only; machine probe OK), any live provider
   call (no keys), rate-limit behavior of free tier, extra-account routing
   against a real provider, CLI `task` end-to-end with real keys.
8. **Exact test count**: **848 passing, 0 failing, 0 skipped** (206 suites).
9. **Final verdict**: Phase 16 complete with honest limitations — identity and
   account management are implemented and unit-tested; nothing live was claimed
   as verified; DPAPI is the documented at-rest option and `.ai-os/` is now
   Git-ignored.
