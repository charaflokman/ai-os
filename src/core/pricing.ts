/**
 * Phase 16 — honest pricing-tier classification.
 *
 * A model is only classified by what the provider officially documents:
 *  - "local"     — runs on the user's own machine (Ollama daemon); no per-use
 *                  fee. Cost is local compute.
 *  - "free"      — officially free with NO rate limits. Not assigned to any
 *                  current model: none qualifies. Never faked.
 *  - "free_tier" — officially free with rate limits (Google Gemini API free
 *                  tier for Flash models). Live behavior UNVERIFIED.
 *  - "trial"     — promotional credits. Nothing is classified trial today.
 *  - "paid"      — official per-token pricing.
 *  - "unknown"   — not confirmed; NEVER marked free.
 *
 * Mock models are always "unknown" even when their providerKind matches a
 * real provider — a mock is not a free model.
 */
export type PricingTier = "local" | "free" | "free_tier" | "trial" | "paid" | "unknown";

export interface PricingFact {
  tier: PricingTier;
  official: boolean;
  source: string | null;
  note: string | null;
}

export const PRICING_TIER_LABELS: Record<PricingTier, string> = {
  local: "LOCAL",
  free: "FREE",
  free_tier: "FREE TIER",
  trial: "TRIAL/CREDIT",
  paid: "PAID",
  unknown: "UNKNOWN",
};

const PROVIDER_PRICING_FACTS: Record<string, PricingFact> = {
  openai: {
    tier: "paid",
    official: true,
    source: "OpenAI platform pricing",
    note: "لا يوجد free tier رسمي لنماذج API — PAID.",
  },
  anthropic: {
    tier: "paid",
    official: true,
    source: "Anthropic pricing",
    note: "لا يوجد free tier رسمي — PAID.",
  },
  google_gemini: {
    tier: "free_tier",
    official: true,
    source: "Google Gemini API free tier (rate-limited)",
    note: "Flash family لديها free tier رسمي محدود بالمعدلات; Pro مدفوع.",
  },
  openrouter: {
    tier: "unknown",
    official: false,
    source: null,
    note: "يعتمد على المزوّد الأساسي — لا ندّعي FREE دون تأكيد.",
  },
  mistral: {
    tier: "paid",
    official: true,
    source: "Mistral La Plateforme pricing",
    note: "نماذج Mistral API مدفوعة لكل رمز.",
  },
  deepseek: {
    tier: "paid",
    official: true,
    source: "DeepSeek API pricing",
    note: "نماذج DeepSeek API مدفوعة لكل رمز.",
  },
  groq: {
    tier: "paid",
    official: true,
    source: "Groq Console pricing",
    note: "نماذج Groq مدفوعة لكل رمز (خطة مجانية محدودة — غير موثقة هنا).",
  },
  local: {
    tier: "local",
    official: true,
    source: "Ollama local daemon",
    note: "تشغيل محلي على جهاز المستخدم (لا رسوم لكل استخدام).",
  },
};

const MODEL_TIER_OVERRIDES: Record<string, PricingTier> = {
  "gemini-2.5-flash": "free_tier",
  "gemini-2.0-flash": "free_tier",
  "gemini-2.5-pro": "paid",
};

const UNKNOWN_FACT: PricingFact = {
  tier: "unknown",
  official: false,
  source: null,
  note: "غير مؤكد — لا يُصنّف FREE.",
};

/** Provider-level fact; mock providers always fall back to unknown. */
export function providerPricingFact(providerKind: string, providerId: string): PricingFact {
  if (providerId.toLowerCase().startsWith("mock")) return UNKNOWN_FACT;
  return PROVIDER_PRICING_FACTS[providerKind] ?? UNKNOWN_FACT;
}

/** Model-level tier. Mock models are always unknown, never free. */
export function pricingTierFor(modelId: string, providerKind: string, providerId: string): PricingTier {
  if (providerId.toLowerCase().startsWith("mock")) return "unknown";
  return MODEL_TIER_OVERRIDES[modelId] ?? providerPricingFact(providerKind, providerId).tier;
}
export function pricingTierLabel(tier: PricingTier): string {
  return PRICING_TIER_LABELS[tier];
}
