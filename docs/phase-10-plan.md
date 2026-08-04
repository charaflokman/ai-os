# Phase 10 — Provider & Routing Maturity: Plan

Status: **COMPLETE — VERIFIED** · Date: 2026-08-01 · Baseline: 786/786 · Final: **796/796 pass, 0 fail**

## Goal

Classify every provider feature by maturity, prove capability accuracy (what a model advertises must match what it can do), and lock the routing decision order.

## Audit (Step B–D): what was found

Independent audit of all six adapter implementations (mock + gemini, anthropic, openai, openrouter, ollama) against their model catalogs:

- **One true contradiction**: Ollama `getCapabilities()` hardcoded `research = false` while `listModels()` advertised `research` for `llama3.2:3b`/`llama3.2:8b` (128k ctx). Two surfaces of the same provider disagreed.
- **Mock over-claims**: blanket catalog defaults gave weak models (`mock-openai-cheap`, `mock-openrouter-cheap`, `mock-local-small`) a `coding` capability they cannot perform.
- **Documented heuristics**: Gemini `reasoning` is a quality proxy (no `supportsReasoning` field); Gemini `web_search` is config-backed and invisible in `listModels()`; Anthropic `structured_output` is prompt-based (EMULATED); capability thresholds differ per provider; `image_generation` is dead code-wide.
- **Routing order already correct**: `buildResourcePlan` filters policy → availability(health) → model policy status → context → capabilities → quota → scoring; `fallbackRoutes` excludes the primary; retry (same route) is disjoint from fallback (different route) — Phase 9's D1/D2 lock this.

## Changes made

1. `ollamaProvider.ts:83` — `caps.research` derived from the 100k context threshold (consistent with catalog and the other real providers).
2. `mockCatalog.ts` — per-model `supports.code = false` for the three weak mock models.
3. `tests/registry.test.ts` — corrected the expectation that documented the old over-claim.
4. New `tests/phase10_provider_maturity.test.ts` (10 tests): capability-vs-catalog consistency across every registered model, never-true flags, routing plan invariants.
5. `docs/provider-integration-matrix.md` — capability-maturity matrix (PROVIDER-NATIVE/EMULATED/POST-HOC VALIDATED/UNVERIFIED), accuracy summary, documented routing order.

## Exit criteria (§10.1–§10.4) — status

- §10.1 Provider matrix with per-feature status — **verified** (matrix updated; UNVERIFIED = Gemini header telemetry only).
- §10.2 Capability accuracy — **verified** (test A1–A6 across all 11 providers / 23 models; contradictions fixed).
- §10.3 Routing ordering — **verified** (documented exact order; policy → availability → policy status → context → capabilities → quota → health → scoring).
- §10.4 Retry = same route, fallback = different route — **verified** (Phase 9 D1/D2 + Phase 10 C1; `fallbackModelIds` never includes the primary).

## Validation

- `npm test`: **796/796 pass, 0 fail** (786 baseline + 10 new).
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (honest skip, no credentials).
- Repo `workspace/` after the final run contains only `.ai-os`.

## Exit gate classification

**COMPLETE — VERIFIED.** No residual defects; no new dependencies; no weakened assertions; one test corrected to assert the honest behavior.
