# AI OS Provider Integration Matrix

Last updated: 2026-08-01 (Phase 10 — capability accuracy verification)

This document defines the technical capabilities, authentication mechanisms, token/quota telemetry APIs, capability flags, and policy compliance statuses for all supported AI OS model providers.

## Capability Maturity (Phase 10, §10.1)

Feature status per provider: **PROVIDER-NATIVE** = uses the provider's official mechanism; **EMULATED** = implemented in-app (prompt/schema wrapping); **POST-HOC VALIDATED** = verified against recorded responses; **UNVERIFIED** = implemented but not yet confirmed against a live provider; **N/A** = not applicable.

| Feature | Gemini | Anthropic | OpenAI | OpenRouter | Ollama (local) |
|---|---|---|---|---|---|
| `execute()` completion | IMPLEMENTED (SDK) | IMPLEMENTED | IMPLEMENTED | IMPLEMENTED | IMPLEMENTED |
| `stream()` | IMPLEMENTED (native) | IMPLEMENTED (native) | IMPLEMENTED (native) | IMPLEMENTED (native) | IMPLEMENTED (native) |
| `countTokens()` | PROVIDER-NATIVE | PROVIDER-NATIVE | PROVIDER-NATIVE (usage-reported) | PROVIDER-NATIVE (key endpoint) | N/A (local estimate) |
| Structured output | PROVIDER-NATIVE (`responseSchema`) | **EMULATED** (prompt instruction only, no native JSON mode) | PROVIDER-NATIVE (`response_format: json_schema`) | PROVIDER-NATIVE (per-model pass-through) | EMULATED (`format: json`) |
| Tool calling | PROVIDER-NATIVE | PROVIDER-NATIVE | PROVIDER-NATIVE | PROVIDER-NATIVE | PROVIDER-NATIVE (supported models) |
| Web search / grounding | PROVIDER-NATIVE (grounding config) | N/A | N/A | N/A | N/A |
| Rate-limit headers | **UNVERIFIED** (SDK hides raw headers; quota reconciled by tokens only) | POST-HOC VALIDATED (execute + stream) | POST-HOC VALIDATED (execute + stream) | POST-HOC VALIDATED (execute + stream) | N/A (local, no quota) |
| Key / balance telemetry | N/A | N/A | N/A | POST-HOC VALIDATED (`/api/v1/key`) | N/A |
| `reasoning` capability flag | **EMULATED** (quality proxy ≥ 0.85; no `supportsReasoning` field) | PROVIDER-NATIVE (`supportsReasoning`) | PROVIDER-NATIVE (`supportsReasoning`) | PROVIDER-NATIVE (`supportsReasoning`) | PROVIDER-NATIVE (`supportsReasoning`) |

## Capability Accuracy (Phase 10, §10.2)

Verified by `tests/phase10_provider_maturity.test.ts` for every registered model (mock + real):

- `coding`/`tool_calling`/`structured_output`/`vision` always mirror the catalog `supports` flags.
- `research` always matches the advertised task types.
- No registered model claims `image_generation`; `web_search` is claimed only by Gemini (native grounding).
- Fixes applied in this phase:
  - Ollama `research` was hardcoded `false` while `taskTypes` advertised `research` for llama3.2:3b/8b (128k ctx) — now derived from the same 100k threshold as the catalog.
  - Weak mock models (`mock-openai-cheap`, `mock-openrouter-cheap`, `mock-local-small`) claimed `coding` via blanket catalog defaults — now `supports.code = false` for those entries.
- Known honest limitations (documented, not defects): Gemini `web_search` is config-backed and not exposed through `listModels()`; Anthropic `structured_output` is prompt-based (EMULATED); capability thresholds differ per provider (long_context 30k mock vs 100k real; fast_response 200–700ms; low_cost per-tier) — routing treats them as documented heuristics.

## Routing Order (Phase 10, §10.3)

`ModelRouter.buildResourcePlan` filters candidates in this exact order (policy → availability → policy status → context → capabilities → quota → health → scoring):

1. Policy: `PolicyEngine.canUseResource(account, "api_call")` — PROHIBITED or UNKNOWN policy blocks; UNKNOWN requires human approval.
2. Availability: `providerUnavailable()` (health check UNAVAILABLE) and registered-provider presence.
3. Policy status of the model itself: PROHIBITED / UNKNOWN block.
4. Context window: `contextWindowTokens >= requiredTokens`.
5. Capabilities: `getMissingCapabilities` for difficulty-required flags (coding/reasoning/research/long_context).
6. Quota: `hasQuota(account, requiredTokens)` — selected only if sufficient; otherwise recorded as a quota-blocked reason.
7. Health: provider health (UNAVAILABLE) is consulted at step 2; DEGRADED providers remain legal candidates.
8. Scoring: `scoreRoute` ranks legal candidates (quality weight by complexity, reliability, task fit, capability bonus, local bonus, minus cost and latency penalties); `fallbackModelIds` = next 3 ranked routes, never including the primary.

`fallbackRoutes(primary)` returns only routes with a **different** `modelId` than the primary, re-filtered and re-ranked — retry stays on the same route (`callWithRetry`, only RATE_LIMIT/TIMEOUT/NETWORK_ERROR/PROVIDER_ERROR), fallback moves to a different route.

## Provider Integration Matrix

| Feature / Dimension | Google Gemini | Anthropic Claude | OpenAI | OpenRouter | Local (Ollama / Local LLM) |
|---|---|---|---|---|---|
| **Official SDK / Library** | `@google/genai` / `@google/generative-ai` | `@anthropic-ai/sdk` | `openai` | OpenAI SDK compatible / Fetch | `@ollama/sdk` or OpenAI compatible client |
| **Primary Endpoint** | `https://generativelanguage.googleapis.com/v1beta` | `https://api.anthropic.com/v1` | `https://api.openai.com/v1` | `https://openrouter.ai/api/v1` | `http://localhost:11434/v1` |
| **Authentication Method** | API Key (`GEMINI_API_KEY`) / OAuth2 | API Key (`ANTHROPIC_API_KEY`) | API Key (`OPENAI_API_KEY`) | Bearer Token (`OPENROUTER_API_KEY`) / OAuth2 (PKCE, Phase 17) | Local (`none`) |
| **Primary Models** | `gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-2.0-flash` | `claude-3-7-sonnet`, `claude-3-5-sonnet`, `claude-3-5-haiku` | `gpt-4o`, `gpt-4o-mini`, `o3-mini`, `o1` | Multi-model aggregator (Llama 3.3, DeepSeek R1, Claude, GPT-4o) | `llama3.2`, `qwen2.5-coder`, `deepseek-r1:14b` |
| **Max Context Window** | 1,048,576 – 2,097,152 tokens | 200,000 tokens | 128,000 tokens | Model-dependent (8K – 1M) | Model/hardware dependent (4K – 32K) |
| **Token Counting API** | `client.models.countTokens()` | `client.messages.countTokens()` | `tiktoken` / `usage` response | Response metadata / local heuristic | Response metadata (`prompt_eval_count`) |
| **Usage Telemetry API** | `usageMetadata` (`promptTokenCount`, `candidatesTokenCount`) | `usage` (`input_tokens`, `output_tokens`, `cache_creation_input_tokens`) | `usage` (`prompt_tokens`, `completion_tokens`, `reasoning_tokens`) | `usage` response + `GET /api/v1/key` balance | Response metadata |
| **Rate Limit Telemetry** | Headers (`x-ratelimit-remaining-requests`, `x-ratelimit-remaining-tokens`) | Headers (`anthropic-ratelimit-requests-remaining`, `anthropic-ratelimit-tokens-remaining`) | Headers (`x-ratelimit-remaining-requests`, `x-ratelimit-remaining-tokens`) | Key info endpoint (`GET /api/v1/key`) | Unlimited local hardware capacity |
| **Free Tier Data Privacy** | `RESTRICTED` (unpaid AI Studio data may be reviewed for quality) | `RESTRICTED` (API key usage paid by token; no free API tier) | `RESTRICTED` (usage tier credit limits apply) | `RESTRICTED` (free models have zero-data-retention options) | `ALLOWED` (100% local, no data leaves host) |
| **Structured Output** | `responseSchema` (JSON Schema) | Tool calling / `output_format` | `response_format: { type: "json_schema" }` | OpenRouter JSON schema pass-through | Format schema / JSON mode |
| **Tool Calling / Functions** | `tools: [{ functionDeclarations: [...] }]` | `tools: [{ name, description, input_schema }]` | `tools: [{ type: "function", function: ... }]` | OpenAI tool format pass-through | Tool calling support in supported models |
| **Search / Grounding** | `google_search` built-in grounding tool | N/A (requires external tool) | `web_search` / Perplexity integration | Provider web search extensions | N/A (requires external tool) |
| **Reasoning Support** | Dynamic thinking (`gemini-2.0-flash-thinking`) | Extended Thinking (`claude-3-7-sonnet`) | Reasoning tokens (`o1`, `o3-mini`) | DeepSeek R1 / Reasoning models | DeepSeek R1 local distills |
| **Policy: Multiple Accounts** | `UNKNOWN` (must treat as disabled) | `RESTRICTED` | `RESTRICTED` | `PROHIBITED` (one account per person/org) | `ALLOWED` (local compute) |
| **Policy: Free Quota Accumulation** | `PROHIBITED` | `PROHIBITED` | `PROHIBITED` | `PROHIBITED` | `ALLOWED` (local compute) |
| **Policy: API Automation** | `ALLOWED` (via official keys & SDKs) | `ALLOWED` (via Console API keys) | `ALLOWED` (via official API keys) | `ALLOWED` (via official bearer token) | `ALLOWED` (local daemon) |
| **Policy: Browser Automation** | `RESTRICTED` (no anti-abuse/captcha bypass) | `UNKNOWN` (prefer API; web UI prohibited) | `UNKNOWN` (prefer API; web UI prohibited) | `RESTRICTED` (no scraping site) | `N/A` |
| **Integration Recommended Order** | **1st (Phase 2.7)** | **2nd (Phase 2.9a)** | **3rd (Phase 2.9b)** | **4th (Phase 2.9c)** | **0th / Local baseline** |

---

## Implementation Status (Rate Limit Telemetry)

Updated 2026-07-31 — Gate 4.0 (stream-path quota reconciliation); authentication rows
updated 2026-08-02 (Phase 17 — OAuth for Gemini + OpenRouter). The authoritative,
per-provider connection facts (official auth kinds, oauth availability, free-tier
status) live in `docs/account-provider-registry.md`; this matrix summarizes them.

- Execute path: openai / openrouter / anthropic / ollama capture rate-limit headers (`collectRateLimitHeaders` + `parseRetryAfter` where applicable) into `metadata.rateLimitHeaders` / `metadata.retryAfterSeconds`, consumed by `reconcileQuota` → `QuotaManager.updateFromHeaders`.
- Stream path: same capture now applies in `stream()` for the four fetch-based providers; `streamRoute` propagates `metadata` to the synthetic result so `reconcileQuota` applies headers identically.
- Gemini: the `@google/genai` SDK does not expose raw response headers, so both its execute and stream paths reconcile by token consumption only (`consumeQuota`). `x-ratelimit-*` headers remain available at the REST layer (see matrix row) if a future fetch-based transport is adopted; quota is never fabricated.

---

## Detailed Provider Analysis & Rationale

### 1. Google Gemini (`mock-gemini` -> `gemini`) - Recommended FIRST
- **Why First?**:
  - Official `@google/genai` SDK is modern, robust, and supports generous free tier limits for developers via Google AI Studio.
  - Exceptional context window (up to 2,000,000 tokens) ideal for large codebase and document analysis.
  - Native token counting (`countTokens`) and precise usage metadata in API responses.
  - Native Google Search grounding support out-of-the-box.
- **Risks**:
  - Unpaid AI Studio tier logs data for model improvement; sensitive data must use paid GCP Gemini endpoint or local/redacted routing.
  - Rate limits on free tier (15 RPM / 1M TPM for 2.0 Flash) require quota awareness and fallback.

### 2. Anthropic Claude (`mock-anthropic` -> `anthropic`) - Recommended SECOND
- **Why Second?**:
  - Highest quality benchmarks for complex reasoning, architectural refactoring, and code generation (`claude-3-7-sonnet`, `claude-3-5-sonnet`).
  - Extended thinking tokens support for deep analytical tasks.
  - Clear rate limit headers and exact token usage reporting (`input_tokens`, `output_tokens`, `cache_read_input_tokens`).
- **Risks**:
  - Requires pre-funded Console API balance (no perpetual free API tier).
  - Web UI / Pro subscription account pooling is strictly prohibited; must use official Console API keys.

### 3. OpenAI (`mock-openai` -> `openai`) - Recommended THIRD
- **Why Third?**:
  - Industry standard API structure; fast and cost-effective `gpt-4o-mini` and reasoning `o3-mini` models.
  - Native JSON Schema enforcement (`strict: true`).
- **Risks**:
  - Tiered rate limits (Tier 1 starting caps).
  - Multiple account free-tier credit accumulation is prohibited by ToS.

### 4. OpenRouter (`mock-openrouter` -> `openrouter`) - Recommended FOURTH
- **Why Fourth?**:
  - Excellent multi-provider fallback gateway providing access to 200+ models.
  - Exposes key credit balance and rate limit endpoint (`GET /api/v1/key`).
- **Risks**:
  - Hosted third-party gateway model; privacy and data retention depends on upstream provider choice.
  - Terms strictly bar creating multiple accounts to evade limits.

### 5. Local Ollama (`mock-local` -> `local-ollama`) - Baseline Support
- **Why Baseline?**:
  - Zero cost, zero secret requirement, 100% private.
  - Ideal for offline execution, unit tests, and local fallback when internet or quota is unavailable.
- **Risks**:
  - Depends on host hardware (RAM / VRAM / GPU speed).
