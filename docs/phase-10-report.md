# Phase 10 — Provider & Routing Maturity: Report

Status: **COMPLETE — VERIFIED** · Date: 2026-08-01 · Baseline: 786/786 · Final: **796/796 pass, 0 fail**

## 1. What changed (by file)

### `src/providers/local/ollamaProvider.ts` — capability accuracy fix
`getCapabilities` derived `research` as hardcoded `false` while the model catalog (`ollamaModels.ts`) advertises `research` in `taskTypes` for `llama3.2:3b`/`llama3.2:8b` (128k context ≥ 100k threshold). The two surfaces of the same provider disagreed. Now `caps.research = contextWindowTokens >= 100_000` — the same threshold the catalog uses, matching the pattern of the other four real providers.

### `src/providers/mockCatalog.ts` — honest mock capabilities
The `model()` helper defaulted `supports = { tools: true, structuredOutput: true, vision: false, citations: false, code: true }` for every mock model. That made weak models (`mock-openai-cheap` quality 0.62/8k ctx, `mock-openrouter-cheap` 0.58/12k, `mock-local-small` 0.46/4k) claim `coding` they cannot perform. Per-model `supports.code = false` now set for those three entries; tool/structured-output claims remain (the mock genuinely executes tool loops and JSON wrapping).

### `tests/registry.test.ts` — corrected expectation
`model capabilities are correctly derived` asserted `cheap.capabilities.coding === true` with a comment documenting the old over-claim. Updated to the honest `false` and a corrected comment.

### `tests/phase10_provider_maturity.test.ts` (new, 10 tests, 3 blocks)
- **A. capability vs catalog consistency (all providers)**: `coding`/`tool_calling`/`structured_output`/`vision` mirror `supports`; `research` matches advertised task types; coding claims are backed by coding-ish task types; real-provider `reasoning` matches catalog task types (Gemini excluded — quality-proxy heuristic, documented).
- **B. never-true flags**: `image_generation` is claimed by no registered model; `web_search` only by Gemini (native grounding).
- **C. routing invariants**: every legal route carries a reason, non-negative estimates and a fallback list of ≤ 3 that never includes the primary; the corrected mock catalog stays internally consistent (weak models claim no coding/reasoning/high_quality).

### `docs/provider-integration-matrix.md` — maturity sections
Added §10.1 capability-maturity matrix (PROVIDER-NATIVE / EMULATED / POST-HOC VALIDATED / UNVERIFIED per feature), §10.2 capability-accuracy verification summary, and §10.3 routing order (policy → availability → policy status → context → capabilities → quota → health → scoring; retry = same route, fallback = different route).

## 2. Audit findings resolved in this phase

| Finding | Severity | Resolution |
|---|---|---|
| Ollama `research` contradiction (caps false, taskTypes true) | bug | fixed (`ollamaProvider.ts:83`) |
| Weak mock models claim `coding` (blanket defaults) | over-claim | fixed (`mockCatalog.ts`) |
| Gemini `web_search` not exposed via `listModels()` | design gap | documented (config-backed) |
| Anthropic `structured_output` is prompt-based, not native | over-claim | documented (EMULATED) |
| Gemini `reasoning` is a quality proxy | heuristic | documented |
| `low_cost` thresholds differ per provider (e.g. deepseek-r1 0.55 input just above 0.5) | heuristic | documented |
| `image_generation` never true anywhere | dead flag | documented + locked by test B1 |

## 3. Validation

- `npm test`: **796/796 pass, 0 fail** (786 baseline + 10 new; zero regressions from the catalog change).
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (honest skip, no credentials).
- Repo `workspace/` after the final run contains only `.ai-os`.

## 4. Accepted limitations (documented, not defects)

- Per-provider capability thresholds (`long_context` 30k mock vs 100k real, `fast_response` 200–700ms, `low_cost` per-tier) are intentional heuristics, not shared constants; the routing order treats them uniformly as boolean filters.
- Gemini rate-limit header telemetry remains UNVERIFIED (SDK hides raw headers); quota reconciliation for Gemini is token-consumption-based by design.
- Live capability confirmation (§10.2 for real providers) is catalog-based; live verification is deferred to Phase 14 (no credentials present).
