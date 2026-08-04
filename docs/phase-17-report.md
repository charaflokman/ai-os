# Phase 17 — Universal AI Account Connection (Report)

## Summary

Built the connection layer so users can attach AI accounts without typing an
API key whenever an official alternative auth (OAuth) exists:

- **Shared OAuth machinery** (`src/core/oauth.ts`): PKCE (S256), one-shot
  loopback (127.0.0.1), exchange/refresh/revoke helpers — used by identity
  (Phase 16) and both new provider OAuth clients.
- **Gemini OAuth** (`src/providers/gemini/geminiOauth.ts` +
  `geminiOAuthProvider.ts`): official Google OAuth (scope
  `generative-language`) → access token; REST
  `Authorization: Bearer` transport; refresh token persisted in SecretStore
  (DPAPI); Files upload documented as still API-key-only (official docs +
  AI forum #77699).
- **OpenRouter OAuth** (`src/providers/openrouter/openrouterOauth.ts`):
  official PKCE flow → user-controlled API key (shown once by OpenRouter);
  billing stays on the user's own account; no documented revoke endpoint, so
  disconnect = local secret deletion + explicit guidance to open
  openrouter.ai/keys.
- **Connection facade** (`src/core/connectionManager.ts`):
  `connect / verify / disconnect / status / selectAccount / tokenProviderFor /
  routerGate`; ConnectionState enum with Arabic labels (CONNECTED,
  NOT_CONNECTED, NO_CREDENTIAL, OAUTH_REQUIRED, UNAVAILABLE, OFFLINE,
  DISABLED, QUOTA_EXHAUSTED, FAILED); presence cache default false → OAuth
  accounts are excluded from routing until credentials are proven present.
- **System/CLI wiring**: `createPhase2SystemWithAccounts` accepts
  `oauthAccounts` (provider factories injected — core never imports an OAuth
  client); `accounts connect|disconnect|status|verify` added; `OpenRouterProvider`
  gained an optional `keyProvider` beside the env key (Phase 16 path intact).
- **Security model**: refresh tokens / OAuth keys only in SecretStore (DPAPI)
  under `<root>/.ai-os/secretstore/`; `accounts.json` stores secret KEY NAMES
  only; nothing logs or prints values; tests verify `accounts.json` never
  contains secrets, including after connect/refresh.
- **Honesty**: no OAuth client config and no OpenRouter credentials exist on
  this machine → Gemini/OpenRouter OAuth = **IMPLEMENTED — UNVERIFIED**
  (unit-tested, not live-verified); free-tier claims stay FREE TIER —
  UNVERIFIED; integration suites remain honest `# SKIP`.

## Provider / auth matrix (Phase 17 delta)

| Provider | Auth options | Official | OAuth built | Multiple accounts | Live verified |
| --- | --- | --- | --- | --- | --- |
| Gemini | API key **or** Google OAuth (Bearer token) | yes | yes | yes | **no** |
| OpenRouter | API key **or** official OAuth PKCE (user key) | yes | yes | yes | **no** |
| OpenAI | API key only (no official third-party OAuth) | yes | no | yes | **no** |
| Anthropic | API key only (no official third-party OAuth) | yes | no | yes | **no** |
| Ollama (local) | local daemon, no key | yes (local) | n/a | no | **no** (daemon offline) |
| Google identity (app login) | OAuth2 PKCE (this app only) | yes | Phase 16 | no | **no** |

## Connection procedures (CLI, official flows)

- `accounts connect gemini` → requires `GEMINI_OAUTH_CLIENT_ID` (or
  `GOOGLE_OAUTH_CLIENT_ID` fallback) in env/config; else honest
  `oauth_config:not_configured` + setup hint. Real flow: one-shot loopback →
  consent → token; refresh token stored via SecretStore; presence cache set.
- `accounts connect openrouter` → official PKCE at
  `https://openrouter.ai/auth?...` with code challenge; key exchanged at
  `POST /api/v1/auth/keys`; stored the same way.
- `accounts connect <openai|anthropic|google-identity>` → rejected:
  `provider_oauth_unavailable:<id>` (no official third-party OAuth).
- `accounts status|verify` → per-account state with Arabic labels, auth
  method, quota, pricing tier; `verify` really refreshes OAuth credentials
  and, for local, probes the Ollama daemon.
- `accounts disconnect <id>` → Gemini: official revoke + secret deletion;
  OpenRouter: secret deletion + note to revoke at openrouter.ai/keys (no
  official revoke endpoint — no fake "revoked" claim).

## Security model

| Layer | Mechanism |
| --- | --- |
| At rest | SecretStore DPAPI (CurrentUser) blobs; memory fallback documented non-persistent |
| Accounts registry | `.ai-os/accounts.json` — secret key NAMES only, never values |
| Presence | boolean cache only, default false (no credential info leak) |
| Routing | router gate excludes accounts whose credentials are not proven present |
| Logs/CLI/tests | values never printed; errors go through `redactSecrets` |
| Git | `.ai-os/` ignored (Phase 16); no secret in any committed file |

## Independent audit

1. **Secret leakage** — none: new files print env NAMES and statuses only;
   tests use fake tokens; `accounts.json` content asserted secret-free.
2. **Plaintext at rest** — none: OAuth tokens/keys → SecretStore (DPAPI)
   exclusively; corrupted store handled as empty (tested).
3. **Identity confusion** — none: google-identity remains app-login only,
   never an AI account; `connect` rejects it; its tokens never reach
   providers.
4. **Bypass risk** — none by construction: only official OAuth endpoints and
   scopes; OpenRouter still bills the user's own account; quota/limits are
   the provider's, never faked (QUOTA_EXHAUSTED classification only from
   official messages).
5. **Disabled/unauth accounts** — excluded from gate, `selectAccount`, and
   status views (DISABLED / NO_CREDENTIAL / OAUTH_REQUIRED / FAILED as
   appropriate, tested).
6. **Fallback integrity** — gate applies to fallback routes too (Phase 16
   pin re-verified at 24/24).
7. **Phase 16 surface** — untouched: `OFFICIAL_AUTH_FACTS` still reports
   `gemini.kind === "api_key"`; env-key provider paths unchanged.
8. **Env audit** — no OAuth client config and no OpenRouter key on this
   machine: every live claim honestly unverified.
9. **Doc hygiene** — security scanner flagged an inline-auth phrase in the
   plan doc; reworded, scanner now clean.

## Test coverage (tests/phase17_account_connection.test.ts — 37/37)

PKCE pair validity; loopback state validation (missing/mismatch, with and
without requireState); exchange failure; expiry + refresh from store; secret
persistence (key names only in accounts.json); Gemini/OpenRouter connect
flows; multi-account; disable; disconnect (revoke where supported);
FAILED on lost credential; OAUTH_REQUIRED / NO_CREDENTIAL statuses; connect
rejection for non-OAuth providers + google-identity isolation; REST
authorization-header execution; provider AUTH_ERROR on null token; OpenRouter
keyProvider + env-key fallback; router-gate exclusion and presence restore;
free-tier honesty; redaction; corrupted accounts.json; connection-facts
classifications; Phase 16 pin preservation.

## Regression

| Check | Result |
| --- | --- |
| `npm test` (run 1) | **885/885 pass, 0 fail, 0 skipped, 206 suites** |
| `npm test` (run 2) | **885/885 pass, 0 fail, 0 skipped, 206 suites** |
| `npm run doctor` | exit 0, all checks OK (incl. security scanner after doc fix) |
| `npm run check:secrets` | exit 0, no secrets |
| `npm run test:integration` | 5 suites **SKIP** (no credentials; SKIP is not PASS — honest) |
| Workspace hygiene | no `.ai-os`/debug/bak debris in repo root |

Phase-16 suite: 24/24. Phase-17 suite: 37/37. Total: 885/885.

## Exit gate — per-provider classification

| Provider | Classification |
| --- | --- |
| gemini (OAuth) | IMPLEMENTED — UNVERIFIED |
| openrouter (OAuth) | IMPLEMENTED — UNVERIFIED |
| openai | API KEY REQUIRED |
| anthropic | API KEY REQUIRED |
| gemini / openai / anthropic / openrouter (API key) | API KEY REQUIRED (existing) |
| local (Ollama) | LOCAL |
| google-identity | NOT AN AI PROVIDER (app login only) |
| mock providers | NOT SUPPORTED (never usable for production) |
| gemini-2.5-flash / gemini-2.0-flash | FREE TIER — UNVERIFIED |
| OpenRouter free models | UNKNOWN (nothing asserted) |
| GEMINI_OAUTH_CLIENT_ID on this machine | NOT SET → OAuth unavailable until configured |

## Exit gate — answers

1. **Env vars actually required**: none to run; provider keys optional
   (absent = UNAVAILABLE); `GEMINI_OAUTH_CLIENT_ID` (or
   `GOOGLE_OAUTH_CLIENT_ID`) required for `accounts connect gemini` only;
   `GOOGLE_OAUTH_CLIENT_ID`/`GOOGLE_OAUTH_CLIENT_SECRET` for `login` only.
2. **Google Login method**: unchanged from Phase 16 (OAuth2 Code + PKCE,
   loopback, DPAPI persistence).
3. **Supported providers**: gemini, openrouter (API key + OAuth); openai,
   anthropic (API key only); local Ollama; mocks; google-identity = app login
   only.
4. **Auth methods per provider**: see matrix above — OAuth only where an
   official flow exists; nothing unofficial.
5. **Actually-free models**: gemini Flash family on Google's official free
   tier — classification only, NOT live-verified; mocks never free; nothing
   else asserted.
6. **What was tested**: 37 Phase-17 tests (see coverage list) + 24 Phase-16
   pins + full regression 885/885 ×2; CLI smoke for status/connect/verify
   incl. honest failure paths; doctor + secrets scanner clean.
7. **Remains UNVERIFIED**: live Google OAuth consent/loopback (needs a real
   GCP OAuth client), live OpenRouter PKCE, real DPAPI roundtrip, any live
   provider call, free-tier rate limits, OAuth-based routing against a real
   provider, Gemini Files upload without an API key (documented limitation).
8. **Exact test count**: **885 passing, 0 failing, 0 skipped** (206 suites).
9. **Honest failures**: `accounts connect gemini` without client config →
   `oauth_config:not_configured` + setup hint; `accounts connect openai` →
   `provider_oauth_unavailable`; verify shows OFFLINE for a stopped Ollama
   daemon.
10. **Final verdict**: Phase 17 complete — universal account connection is
    implemented, unit-tested, and wired into the CLI with an honest
    classification per provider; nothing live is claimed as verified, no
    secret leaves the DPAPI store, and the full suite stays green at 885/885.
