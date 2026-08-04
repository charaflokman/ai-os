import type { AccountResource, AllocationPart, ModelCatalogEntry, QuotaSnapshot, RouteDecision } from "./types.ts";
import { nowIso } from "./ids.ts";

export function resetQuotaIfNeeded(quota: QuotaSnapshot, at = new Date()): QuotaSnapshot {
  if (new Date(quota.resetAt).getTime() > at.getTime()) return quota;
  const nextReset = new Date(at.getTime() + 60 * 60 * 1000).toISOString();
  return {
    ...quota,
    capturedAt: nowIso(),
    rpmRemaining: quota.rpmLimit,
    tpmRemaining: quota.tpmLimit,
    rpdRemaining: quota.rpdLimit,
    resetAt: nextReset
  };
}

export function hasQuota(account: AccountResource, tokens: number, requests = 1, at = new Date()): boolean {
  if (!account.quota) return false;
  const quota = resetQuotaIfNeeded(account.quota, at);
  if (quota.creditsRemaining !== null && quota.creditsRemaining <= 0) return false;
  return quota.rpmRemaining >= requests && quota.rpdRemaining >= requests && quota.tpmRemaining >= tokens;
}

export function consumeQuota(account: AccountResource, tokens: number, requests = 1, at = new Date()): AccountResource {
  if (!account.quota) throw new Error(`لا توجد quota للمورد ${account.accountResourceId}.`);
  const quota = resetQuotaIfNeeded(account.quota, at);
  if (quota.rpmRemaining < requests || quota.rpdRemaining < requests || quota.tpmRemaining < tokens) {
    throw new Error(`quota_exhausted:${account.accountResourceId}`);
  }
  return {
    ...account,
    quota: {
      ...quota,
      capturedAt: nowIso(),
      rpmRemaining: quota.rpmRemaining - requests,
      rpdRemaining: quota.rpdRemaining - requests,
      tpmRemaining: quota.tpmRemaining - tokens
    }
  };
}

export function canModelHandle(model: ModelCatalogEntry, tokens: number): boolean {
  return model.available && model.contextWindowTokens >= tokens;
}

export function allocateAcrossRoutes(routes: RouteDecision[], accounts: AccountResource[], requiredTokens: number): AllocationPart[] {
  let remaining = requiredTokens;
  const allocation: AllocationPart[] = [];

  for (const route of routes) {
    if (remaining <= 0) break;
    const account = accounts.find((item) => item.accountResourceId === route.accountResourceId);
    if (!account?.quota) continue;
    const quota = resetQuotaIfNeeded(account.quota);
    if (quota.creditsRemaining !== null && quota.creditsRemaining <= 0) continue;
    const allocatable = Math.max(0, Math.min(remaining, quota.tpmRemaining));
    if (allocatable <= 0 || quota.rpmRemaining <= 0 || quota.rpdRemaining <= 0) continue;
    allocation.push({
      providerId: route.providerId,
      accountResourceId: route.accountResourceId,
      modelId: route.modelId,
      allocatedTokens: allocatable
    });
    remaining -= allocatable;
  }

  return remaining <= 0 ? allocation : [];
}
