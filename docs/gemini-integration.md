# Google Gemini Integration

Last updated: 2026-07-31

This document describes how the AI OS Gemini provider works and how to configure and verify it.

## Provider Overview

- `GeminiProvider` implements the full `ProviderAdapter` interface (`src/providers/gemini/geminiProvider.ts`).
- Factory helpers live in `src/providers/gemini/geminiFactory.ts`:
  - `createGeminiProvider(providerId)` — provider instance.
  - `createGeminiAccount(providerId)` — `ProviderAccount` record.
  - `createGeminiCredentialRef(providerId)` — environment-backed credential reference for `GEMINI_API_KEY`.
  - `createGeminiPolicy(providerId)` — `UNKNOWN` policy (human-approval gated).
  - `getGeminiApiKey(providerId)` — resolves the key from the environment (returns `null` when absent).
- Model catalog (`src/providers/gemini/geminiModels.ts`):

| Model | Context window |
|---|---|
| `gemini-2.5-flash` | 1,000,000 tokens |
| `gemini-2.5-pro` | 1,000,000 tokens |
| `gemini-2.0-flash` | 2,000,000 tokens |

## Configuration

Set the API key in the environment (never commit it to source, logs, or traces):

```powershell
$env:GEMINI_API_KEY = "<your-gemini-api-key>"
```

The credential resolver (`src/core/credentialResolver.ts`) only reads whitelisted env names
(`GEMINI_API_KEY` for the `gemini`/`google_gemini` provider IDs). Arbitrary env vars are never read.

## Behavior

- **Authentication**: missing/empty key → `execute` returns a controlled `AUTH_ERROR` (never crashes).
- **Token counting**: `countTokens()` uses `models.countTokens` when a key exists and returns
  `PROVIDER_REPORTED`; on failure or missing key it falls back to the local estimator with
  `ESTIMATED` source. Empty text returns `0` without any network call.
- **Usage metadata**: prompt/candidate/total tokens are always mapped when reported;
  cached (`cachedContentTokenCount`) and reasoning (`thoughtsTokenCount`) tokens are only set when
  Gemini reports them — never invented.
- **Error classification**: status-first (`401/403` → `AUTH_ERROR`, `429` + quota wording →
  `QUOTA_EXHAUSTED`, else `RATE_LIMIT`, `408` → `TIMEOUT`, `400` → `INVALID_REQUEST`,
  `404` → `MODEL_UNAVAILABLE`, `5xx` → `PROVIDER_ERROR`) with message fallbacks for
  `NETWORK_ERROR`, `CONTEXT_TOO_LARGE`, `MALFORMED_RESPONSE`, `POLICY_BLOCK`.
- **Health check**: no key → `UNAVAILABLE`. Local config check → `AVAILABLE` with zero network
  traffic. `healthCheck(true)` performs one lightweight `countTokens` request.
- **Quota**: always `UNKNOWN`; the system never fabricates numeric quota for Gemini.
- **Disabled accounts**: blocked before any network call (controlled `POLICY_BLOCK`).
- **Security**: error messages and trace payloads are redacted; `SecurityScanner` detects
  `AIza-...` Gemini keys and never includes the secret value in findings.

## Wiring

`createPhase2System(root)` in `src/core/system.ts` registers the Gemini provider, policy, and
credential alongside all Phase 1 mock providers in the `ProviderRegistry`, `ModelRegistry`, and
`AccountRegistry`. `createPhase1System` is unchanged and routes only through mocks.

## Verification

Offline (always run):

```powershell
npm test
npm run doctor
```

Live integration tests (only run when `GEMINI_API_KEY` is set):

```powershell
npm run test:integration:gemini
```

Live tests cover real `generateContent`, `healthCheck(true)`, provider `countTokens`
(`PROVIDER_REPORTED`), and the local `ESTIMATED` fallback for an invalid key.
