/**
 * Phase 4 — Live Credential Verification Pipeline
 *
 * Opt-in, credential-gated, bounded, non-secret verification of the real
 * provider transports. This module stays provider-agnostic: it consumes only
 * ProviderAdapter (from ../providers/types.ts), CredentialResolver, and
 * account metadata (authenticationMethod). It never imports a provider
 * implementation and never inspects provider-specific endpoints.
 *
 * Semantics (strict, no fake completion):
 *   - A provider without a credential (or without a reachable local daemon)
 *     is SKIPPED — skipping is NOT a pass.
 *   - A real check failure is a FAIL.
 *   - Mock providers are never "verified" — they are SKIPPED with an
 *     explanatory detail.
 *   - Credential presence is reported masked (env name + presence + length).
 *     The credential value is never read into any output.
 *   - Every request is bounded by LIVE_VERIFY_BOUNDS.
 *
 * Exit-code contract (applied by the CLI): 0 when no FAIL occurred
 * (skipped/verified both acceptable), 1 when any FAIL occurred.
 */

import { CredentialResolver, PROVIDER_ENV_MAP } from "./credentialResolver.ts";
import { redactSecrets } from "./tracing.ts";
import type { CompletionRequest, ProviderAdapter } from "../providers/types.ts";

export const LIVE_VERIFY_BOUNDS = {
  maxTokensPerRequest: 32,
  maxPromptChars: 200,
  checkTimeoutMs: 30_000,
  healthTimeoutMs: 15_000,
  ollamaProbeTimeoutMs: 3_000,
  maxRequestsPerProvider: 4,
} as const;

export type LiveCheckStatus = "PASS" | "FAIL" | "SKIP";

export interface LiveCheckResult {
  name: string;
  status: LiveCheckStatus;
  detail?: string;
  latencyMs?: number;
}

export interface LiveProviderResult {
  providerId: string;
  authenticationMethod: string;
  status: "VERIFIED" | "FAILED" | "SKIPPED";
  credential: { envName: string; present: boolean; length: number } | null;
  checks: LiveCheckResult[];
}

export interface LiveVerificationReport {
  startedAt: string;
  finishedAt: string;
  providers: LiveProviderResult[];
  summary: { verified: number; failed: number; skipped: number; pass: number; fail: number; skip: number };
}

export interface LiveVerifyDeps {
  resolver?: CredentialResolver;
  probeLocalDaemon?: () => Promise<boolean>;
  now?: () => Date;
}

const KNOWN_ERROR_CLASSES = new Set([
  "MODEL_UNAVAILABLE",
  "INVALID_REQUEST",
  "RATE_LIMIT",
  "AUTH_ERROR",
  "QUOTA_EXHAUSTED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "POLICY_BLOCK",
  "PROVIDER_ERROR",
  "CONTEXT_TOO_LARGE",
  "MALFORMED_RESPONSE",
]);

function isBoundedCompletionRequest(request: CompletionRequest): boolean {
  return (
    request.maxTokens !== undefined &&
    request.maxTokens <= LIVE_VERIFY_BOUNDS.maxTokensPerRequest &&
    (request.prompt?.length ?? 0) <= LIVE_VERIFY_BOUNDS.maxPromptChars &&
    (request.systemPrompt?.length ?? 0) <= LIVE_VERIFY_BOUNDS.maxPromptChars
  );
}

function minimalRequest(provider: ProviderAdapter, modelId: string): CompletionRequest {
  return {
    taskId: "live_verify",
    nodeId: "verify",
    modelId,
    inputTokens: 5,
    outputTokens: LIVE_VERIFY_BOUNDS.maxTokensPerRequest,
    prompt: "Say exactly: ping",
    temperature: 0,
    maxTokens: LIVE_VERIFY_BOUNDS.maxTokensPerRequest,
    signal: AbortSignal.timeout(LIVE_VERIFY_BOUNDS.checkTimeoutMs),
  };
}

function classifiedErrorDetail(result: { error?: { code?: string; message?: string } }): string {
  return `${result.error?.code ?? "UNKNOWN_ERROR"}: ${redactSecrets(result.error?.message ?? "")}`;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`timeout:${label}`)), ms);
    }),
  ]);
}

export function maskedCredentialPresence(providerId: string, resolver = new CredentialResolver()): { envName: string; present: boolean; length: number } | null {
  const envName = PROVIDER_ENV_MAP[providerId.toLowerCase()];
  if (!envName) return null;
  const value = process.env[envName];
  const present = Boolean(value && value.trim().length > 0);
  return { envName, present, length: present ? value!.trim().length : 0 };
}

async function defaultProbeLocalDaemon(): Promise<boolean> {
  try {
    const response = await fetch("http://localhost:11434/api/version", {
      signal: AbortSignal.timeout(LIVE_VERIFY_BOUNDS.ollamaProbeTimeoutMs),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function verifyProvider(
  provider: ProviderAdapter,
  deps: LiveVerifyDeps = {}
): Promise<LiveProviderResult> {
  const resolver = deps.resolver ?? new CredentialResolver();
  const probeLocalDaemon = deps.probeLocalDaemon ?? defaultProbeLocalDaemon;
  const account = provider.getAccount();
  const checks: LiveCheckResult[] = [];
  const base: Omit<LiveProviderResult, "status" | "checks"> = {
    providerId: provider.providerId,
    authenticationMethod: account.authenticationMethod,
    credential: null,
  };

  const envName = PROVIDER_ENV_MAP[provider.providerId.toLowerCase()];
  if (account.authenticationMethod === "mock") {
    return {
      ...base,
      status: "SKIPPED",
      checks: [{ name: "gate", status: "SKIP", detail: "mock providers are not subject to live verification" }],
    };
  }

  if (account.authenticationMethod === "local") {
    if (!(await probeLocalDaemon())) {
      return {
        ...base,
        status: "SKIPPED",
        checks: [{ name: "gate", status: "SKIP", detail: "local daemon unreachable (http://localhost:11434)" }],
      };
    }
  } else {
    const presence = envName ? maskedCredentialPresence(provider.providerId, resolver) : null;
    base.credential = presence;
    if (!presence || !presence.present) {
      return {
        ...base,
        status: "SKIPPED",
        checks: [{ name: "gate", status: "SKIP", detail: `no credential (${envName ?? "unknown env"} absent); skipped, not passed` }],
      };
    }
    if (!resolver.hasProviderCredential(provider.providerId)) {
      return {
        ...base,
        status: "SKIPPED",
        checks: [{ name: "gate", status: "SKIP", detail: "credential not resolvable through CredentialResolver" }],
      };
    }
  }

  // --- health --------------------------------------------------------------
  try {
    const started = Date.now();
    const health = await withTimeout(
      Promise.resolve(provider.healthCheck(true)),
      LIVE_VERIFY_BOUNDS.healthTimeoutMs,
      "health"
    );
    checks.push(
      health.status === "AVAILABLE"
        ? { name: "health", status: "PASS", detail: `status ${health.status}`, latencyMs: Date.now() - started }
        : { name: "health", status: "FAIL", detail: `status ${health.status}${health.reason ? ` (${redactSecrets(health.reason)})` : ""}`, latencyMs: Date.now() - started }
    );
  } catch (error) {
    checks.push({ name: "health", status: "FAIL", detail: redactSecrets(error instanceof Error ? error.message : String(error)) });
  }

  // --- execute -------------------------------------------------------------
  const modelId = provider.listModels()[0]?.modelId;
  const executeRequest = modelId ? minimalRequest(provider, modelId) : null;
  if (!executeRequest) {
    checks.push({ name: "execute", status: "FAIL", detail: "provider exposes no models" });
  } else if (!isBoundedCompletionRequest(executeRequest)) {
    checks.push({ name: "execute", status: "FAIL", detail: "request bounds violated" });
  } else {
    try {
      const started = Date.now();
      const result = await provider.execute(executeRequest);
      const latencyMs = Date.now() - started;
      if (result.success !== true) {
        checks.push({ name: "execute", status: "FAIL", detail: classifiedErrorDetail(result), latencyMs });
      } else if (typeof result.content !== "string" || result.content.length === 0) {
        checks.push({ name: "execute", status: "FAIL", detail: "empty response", latencyMs });
      } else {
        checks.push({
          name: "execute",
          status: "PASS",
          detail: `model ${executeRequest.modelId}, usage.source ${result.usage.source}`,
          latencyMs,
        });
      }
    } catch (error) {
      checks.push({ name: "execute", status: "FAIL", detail: redactSecrets(error instanceof Error ? error.message : String(error)) });
    }
  }

  // --- streaming -----------------------------------------------------------
  if (typeof provider.stream !== "function") {
    checks.push({ name: "stream", status: "SKIP", detail: "provider has no stream() implementation" });
  } else if (executeRequest) {
    try {
      const started = Date.now();
      const events: string[] = [];
      const result = await withTimeout(
        provider.stream(executeRequest, (event) => {
          if (event.kind === "delta") events.push("delta");
          if (event.kind === "finish") events.push("finish");
        }),
        LIVE_VERIFY_BOUNDS.checkTimeoutMs,
        "stream"
      );
      const latencyMs = Date.now() - started;
      if (result.success !== true) {
        checks.push({ name: "stream", status: "FAIL", detail: classifiedErrorDetail(result), latencyMs });
      } else if (typeof result.content !== "string" || result.content.length === 0) {
        checks.push({ name: "stream", status: "FAIL", detail: "empty streamed content", latencyMs });
      } else {
        checks.push({ name: "stream", status: "PASS", detail: `deltas ${events.filter((e) => e === "delta").length}, finish ${events.includes("finish") ? "emitted" : "absent"}`, latencyMs });
      }
    } catch (error) {
      checks.push({ name: "stream", status: "FAIL", detail: redactSecrets(error instanceof Error ? error.message : String(error)) });
    }
  }

  // --- error classification -------------------------------------------------
  if (modelId) {
    const badRequest: CompletionRequest = {
      ...minimalRequest(provider, modelId),
      modelId: "nonexistent-model-verify-probe",
      prompt: "Say exactly: ping",
    };
    try {
      const started = Date.now();
      const result = await provider.execute(badRequest);
      const latencyMs = Date.now() - started;
      if (result.success === true) {
        checks.push({ name: "error_classification", status: "FAIL", detail: "invalid model request succeeded unexpectedly", latencyMs });
      } else {
        const code = result.error?.code ?? "UNKNOWN_ERROR";
        if (KNOWN_ERROR_CLASSES.has(code) && code !== "UNKNOWN_ERROR") {
          checks.push({ name: "error_classification", status: "PASS", detail: `classified as ${code}`, latencyMs });
        } else {
          checks.push({ name: "error_classification", status: "FAIL", detail: `unclassified error: ${code}`, latencyMs });
        }
      }
    } catch (error) {
      const code = provider.classifyError(error);
      checks.push(
        KNOWN_ERROR_CLASSES.has(code) && code !== "UNKNOWN_ERROR"
          ? { name: "error_classification", status: "PASS", detail: `classified as ${code}`, }
          : { name: "error_classification", status: "FAIL", detail: redactSecrets(error instanceof Error ? error.message : String(error)) }
      );
    }
  }

  const status: LiveProviderResult["status"] = checks.some((check) => check.status === "FAIL") ? "FAILED" : "VERIFIED";
  return { ...base, status, checks };
}

export async function runLiveVerification(
  providers: ProviderAdapter[],
  deps: LiveVerifyDeps = {}
): Promise<LiveVerificationReport> {
  const startedAt = (deps.now ?? (() => new Date()))();
  const results: LiveProviderResult[] = [];
  for (const provider of providers) {
    results.push(await verifyProvider(provider, deps));
  }
  const summary = { verified: 0, failed: 0, skipped: 0, pass: 0, fail: 0, skip: 0 };
  for (const provider of results) {
    if (provider.status === "VERIFIED") summary.verified += 1;
    else if (provider.status === "FAILED") summary.failed += 1;
    else summary.skipped += 1;
    for (const check of provider.checks) {
      if (check.status === "PASS") summary.pass += 1;
      else if (check.status === "FAIL") summary.fail += 1;
      else summary.skip += 1;
    }
  }
  return { startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(), providers: results, summary };
}

export function renderVerifyReport(report: LiveVerificationReport): string {
  const lines: string[] = [];
  lines.push(`التحقق الحي للمزودين — ${report.providers.length} مزود.`);
  for (const provider of report.providers) {
    const statusLabel = provider.status === "VERIFIED" ? "تم التحقق" : provider.status === "FAILED" ? "فشل التحقق" : "تخطي";
    const authLabel = provider.authenticationMethod === "local" ? "محلي" : provider.authenticationMethod;
    lines.push(`\n[${provider.providerId}] (${statusLabel}) — المصادقة: ${authLabel}`);
    if (provider.credential) {
      lines.push(`  المفتاح: ${provider.credential.present ? `موجود (طول ${provider.credential.length})` : "غير موجود"} — ${provider.credential.envName}`);
    }
    for (const check of provider.checks) {
      const label = check.status === "PASS" ? "ناجح" : check.status === "FAIL" ? "فاشل" : "تخطي";
      lines.push(`  ${label}: ${check.name}${check.detail ? ` — ${check.detail}` : ""}${check.latencyMs !== undefined ? ` (${check.latencyMs}ms)` : ""}`);
    }
  }
  lines.push(`\nالملخص: ${report.summary.verified} مزود تم التحقق منه، ${report.summary.failed} فشل تحققه، ${report.summary.skipped} متخطي. فحوص: ${report.summary.pass} ناجحة، ${report.summary.fail} فاشلة، ${report.summary.skip} متخطية.`);
  if (report.summary.fail > 0) {
    lines.push("النتيجة: FAILED (يوجد فشل تحقق حي).");
  } else if (report.summary.verified === 0) {
    lines.push("النتيجة: لم يُتحقق أي مزود حي (لا مفاتيح/لا محرك محلي) — تخطي، وليس نجاحاً.");
  } else {
    lines.push("النتيجة: PASS.");
  }
  return lines.join("\n");
}
