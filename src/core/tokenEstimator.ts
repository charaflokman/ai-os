export function estimateTokens(text: string): number {
  const normalized = text.trim();
  if (!normalized) return 0;
  const words = normalized.split(/\s+/u).length;
  const punctuation = (normalized.match(/[.,;:!?()[\]{}"'`]/gu) ?? []).length;
  return Math.max(1, Math.ceil(words * 1.35 + punctuation * 0.2));
}

export function estimateOutputTokensForObjective(objective: string): number {
  const lower = objective.toLowerCase();
  if (/\b(production|architecture|complex|refactor|full[-\s]?stack|multi[-\s]?agent|system|database)\b/u.test(lower)) {
    return 2400;
  }
  if (/\b(code|build|implement|test|debug|api|cli|website|app)\b/u.test(lower)) {
    return 1400;
  }
  if (/\b(research|report|analysis|compare|sources|citations)\b/u.test(lower)) {
    return 1800;
  }
  return 600;
}
