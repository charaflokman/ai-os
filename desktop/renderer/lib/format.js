/* AI OS Desktop — status/format helpers (pure, no DOM dependency).
 *
 * Maps authoritative Core values to their i18n keys and visual badge class.
 * Nothing here invents values: unknown/absent data maps to explicit "unknown"
 * buckets, never to zero or placeholder numbers.
 */
(function (global) {
  "use strict";

  function keyOr(key, value) {
    return typeof value === "string" && value.length > 0 ? key : "status.unknown";
  }

  function taskStatusKey(status) {
    if (status === "queued") return "status.pending";
    if (status === "created" || status === "pending" || status === "idle") return `status.${status}`;
    if (status === "running" || status === "completed" || status === "failed" || status === "blocked" || status === "interrupted" || status === "corrupted" || status === "skipped") {
      return `status.${status}`;
    }
    return "status.unknown";
  }

  function nodeStatusKey(status) {
    if (status === "pending" || status === "running" || status === "completed" || status === "failed" || status === "blocked" || status === "skipped") return `status.${status}`;
    return "status.waiting";
  }

  function workflowStatusKey(status) {
    if (status === "pending" || status === "running" || status === "paused" || status === "completed" || status === "failed" || status === "cancelled") return `status.${status}`;
    return "status.unknown";
  }

  function stepStatusKey(status) {
    if (status === "pending" || status === "running" || status === "completed" || status === "failed" || status === "skipped" || status === "cancelled") return `status.${status}`;
    return "status.pending";
  }

  function providerOperationalKey(status) {
    if (status === "available" || status === "unavailable" || status === "unknown") return `providers.operational.${status}`;
    return "providers.operational.unknown";
  }

  function providerOperationalClass(status) {
    if (status === "available") return "ok";
    if (status === "unavailable") return "bad";
    return "unknown";
  }

  function authKey(method) {
    if (method === "local") return "providers.auth.local";
    if (method === "api_key" || method === "env") return "providers.auth.api_key";
    if (method === "oauth") return "providers.auth.oauth";
    if (method === "mock") return "providers.type.mock";
    return "common.unknown";
  }

  function policyKey(status) {
    if (status === "ALLOWED") return "providers.policy.ALLOWED";
    if (status === "PROHIBITED") return "providers.policy.PROHIBITED";
    return "providers.policy.UNKNOWN";
  }

  function badgeClassFor(status) {
    const ok = new Set(["ok", "completed", "success", "active", "available", "healthy", "enabled", "valid", "connected", "pass", "config_available"]);
    const warn = new Set(["warn", "running", "pending", "stale", "degraded", "interrupted", "disabled", "waiting", "skipped", "paused", "cancelled"]);
    const bad = new Set(["bad", "failed", "blocked", "corrupted", "invalid", "disconnected", "unavailable", "fail", "prohibited"]);
    if (ok.has(status)) return "ok";
    if (warn.has(status)) return "warn";
    if (bad.has(status)) return "bad";
    return "unknown";
  }

  function capabilityKey(capability) {
    return `models.cap.${capability}`;
  }

  function quotaSourceKey(source) {
    if (source === "mock") return "quota.mock";
    if (source === "api") return "quota.api";
    if (source === "manual") return "quota.manual";
    return "quota.estimated";
  }

  global.AIOS_FORMAT = { taskStatusKey, nodeStatusKey, workflowStatusKey, stepStatusKey, providerOperationalKey, providerOperationalClass, authKey, policyKey, badgeClass: badgeClassFor, capabilityKey, quotaSourceKey, keyOr };
})(globalThis);