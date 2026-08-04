/**
 * Phase 17 — provider-by-provider connection discovery.
 *
 * Official facts only (researched against provider documentation in
 * 2026-08-02). Anything not confirmed by official docs is UNKNOWN/UNVERIFIED
 * — never assumed. Sources are recorded per provider.
 */

export type OfficialAuthMechanism = "api_key" | "oauth" | "local" | "unsupported";
export type OAuthKind = "google_oauth" | "openrouter_pkce" | null;
export type ImplementationStatus =
  | "IMPLEMENTED"
  | "IMPLEMENTED — UNVERIFIED"
  | "API_KEY_REQUIRED"
  | "OAUTH_AVAILABLE"
  | "NOT_SUPPORTED"
  | "UNAVAILABLE"
  | "LOCAL"
  | "FREE TIER — UNVERIFIED"
  | "FREE TIER — VERIFIED";

export interface ProviderConnectionFact {
  providerId: string;
  officialAuth: OfficialAuthMechanism[];
  /** Officially documented OAuth that grants API/model access. */
  oauthAvailable: boolean;
  oauthKind: OAuthKind;
  /** How to enable OAuth (env/client config) or why it is unavailable. */
  oauthNote: string;
  /** Official source URL for the auth claim. */
  oauthDocs: string | null;
  /** True when the API key remains the (or a) required official mechanism. */
  apiKeyRequired: boolean;
  /** True when official OAuth can replace the API key for core requests. */
  apiKeyOptionalWithOAuth: boolean;
  multipleAccounts: boolean;
  /** Officially documented free / free-tier models (classification only). */
  freeTierModels: string[];
  freeTierVerified: boolean;
  local: boolean;
  implementationStatus: ImplementationStatus;
  docs: string;
}

export const CONNECTION_FACTS: Record<string, ProviderConnectionFact> = {
  gemini: {
    providerId: "gemini",
    officialAuth: ["api_key", "oauth"],
    oauthAvailable: true,
    oauthKind: "google_oauth",
    oauthNote:
      "رسمي: OAuth 2.0 عبر Google (scope generative-language) بديلاً عن المفتاح لاستدعاءات التوليد. يتطلب مشروع Google Cloud مع تفعيل Generative Language API و OAuth client (loopback). ملفات الرفع Files API ما زالت تتطلب مفتاحًا (قيود رسمية موثقة).",
    oauthDocs: "https://ai.google.dev/gemini-api/docs/oauth",
    apiKeyRequired: false,
    apiKeyOptionalWithOAuth: true,
    multipleAccounts: true,
    freeTierModels: ["gemini-2.5-flash", "gemini-2.0-flash"],
    freeTierVerified: false,
    local: false,
    implementationStatus: "IMPLEMENTED — UNVERIFIED",
    docs: "https://ai.google.dev/gemini-api/docs",
  },
  openai: {
    providerId: "openai",
    officialAuth: ["api_key"],
    oauthAvailable: false,
    oauthKind: null,
    oauthNote:
      "لا يوجد OAuth رسمي يسمح لتطبيق خارجي باستخدام API المزوّد (لا يوجد /oauth/authorize منصة؛ Codex OAuth نمط غير رسمي لأدوات الطرف الثالث ولا يعتمد). الطريقة الرسمية الوحيدة: API key.",
    oauthDocs: null,
    apiKeyRequired: true,
    apiKeyOptionalWithOAuth: false,
    multipleAccounts: true,
    freeTierModels: [],
    freeTierVerified: false,
    local: false,
    implementationStatus: "API_KEY_REQUIRED",
    docs: "https://platform.openai.com/docs/api-reference/authentication",
  },
  anthropic: {
    providerId: "anthropic",
    officialAuth: ["api_key"],
    oauthAvailable: false,
    oauthKind: null,
    oauthNote:
      "لا يوجد برنامج OAuth رسمي لأطراف ثالثة. Anthropic يحظر (فبراير 2026، وتفعيل يناير 2026) استخدام OAuth اشتراكات Free/Pro/Max في أي أداة خارجية — Consumer ToS. تدفق Claude Code داخلي غير عام (client ID مثبت، واجهة داخلية). الطريقة الرسمية: API key فقط.",
    oauthDocs: null,
    apiKeyRequired: true,
    apiKeyOptionalWithOAuth: false,
    multipleAccounts: true,
    freeTierModels: [],
    freeTierVerified: false,
    local: false,
    implementationStatus: "API_KEY_REQUIRED",
    docs: "https://docs.anthropic.com/en/api/getting-started",
  },
  openrouter: {
    providerId: "openrouter",
    officialAuth: ["api_key", "oauth"],
    oauthAvailable: true,
    oauthKind: "openrouter_pkce",
    oauthNote:
      "رسمي: OAuth PKCE (openrouter.ai/auth + /api/v1/auth/keys) يُنتج مفتاح API مملوكًا للمستخدم بموافقة المتصفح — بدون إدخال يدوي للمفتاح. لا حاجة لـ client id على localhost. الفوترة تبقى على حساب المستخدم (هذه هي الآلية الرسمية نفسها).",
    oauthDocs: "https://openrouter.ai/docs/guides/overview/auth/oauth",
    apiKeyRequired: true,
    apiKeyOptionalWithOAuth: true,
    multipleAccounts: true,
    freeTierModels: [],
    freeTierVerified: false,
    local: false,
    implementationStatus: "IMPLEMENTED — UNVERIFIED",
    docs: "https://openrouter.ai/docs/api-reference/authentication",
  },
  mistral: {
    providerId: "mistral",
    officialAuth: ["api_key"],
    oauthAvailable: false,
    oauthKind: null,
    oauthNote: "الطريقة الرسمية: API key (La Plateforme).",
    oauthDocs: null,
    apiKeyRequired: true,
    apiKeyOptionalWithOAuth: false,
    multipleAccounts: true,
    freeTierModels: [],
    freeTierVerified: false,
    local: false,
    implementationStatus: "IMPLEMENTED — UNVERIFIED",
    docs: "https://docs.mistral.ai/api/",
  },
  deepseek: {
    providerId: "deepseek",
    officialAuth: ["api_key"],
    oauthAvailable: false,
    oauthKind: null,
    oauthNote: "الطريقة الرسمية: API key (منصة DeepSeek).",
    oauthDocs: null,
    apiKeyRequired: true,
    apiKeyOptionalWithOAuth: false,
    multipleAccounts: true,
    freeTierModels: [],
    freeTierVerified: false,
    local: false,
    implementationStatus: "IMPLEMENTED — UNVERIFIED",
    docs: "https://api-docs.deepseek.com/",
  },
  groq: {
    providerId: "groq",
    officialAuth: ["api_key"],
    oauthAvailable: false,
    oauthKind: null,
    oauthNote: "الطريقة الرسمية: API key (console.groq.com).",
    oauthDocs: null,
    apiKeyRequired: true,
    apiKeyOptionalWithOAuth: false,
    multipleAccounts: true,
    freeTierModels: [],
    freeTierVerified: false,
    local: false,
    implementationStatus: "IMPLEMENTED — UNVERIFIED",
    docs: "https://console.groq.com/docs",
  },
  local: {
    providerId: "local",
    officialAuth: ["local"],
    oauthAvailable: false,
    oauthKind: null,
    oauthNote: "Ollama محلي — لا مفاتيح ولا OAuth؛ اتصال بالخادم المحلي فقط.",
    oauthDocs: null,
    apiKeyRequired: false,
    apiKeyOptionalWithOAuth: false,
    multipleAccounts: false,
    freeTierModels: [],
    freeTierVerified: false,
    local: true,
    implementationStatus: "LOCAL",
    docs: "https://docs.ollama.com",
  },
  "google-identity": {
    providerId: "google-identity",
    officialAuth: ["oauth"],
    oauthAvailable: true,
    oauthKind: "google_oauth",
    oauthNote: "هوية تطبيق فقط (openid email profile) — ليست وصولًا لأي مزوّد AI.",
    oauthDocs: "https://developers.google.com/identity/protocols/oauth2",
    apiKeyRequired: false,
    apiKeyOptionalWithOAuth: false,
    multipleAccounts: false,
    freeTierModels: [],
    freeTierVerified: false,
    local: false,
    implementationStatus: "IMPLEMENTED — UNVERIFIED",
    docs: "https://developers.google.com/identity/protocols/oauth2",
  },
};

export function connectionFactFor(providerId: string): ProviderConnectionFact | undefined {
  return CONNECTION_FACTS[providerId.toLowerCase()];
}
