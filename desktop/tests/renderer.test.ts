/**
 * AI OS Desktop — renderer tests (headless, no Electron, no DOM).
 *
 * Two layers:
 *  1. Pure-module behavior: the i18n runtime, router and formatter run in a
 *     real VM context and are exercised with real assertions (locale parity,
 *     key coverage for every t() call in app-main.js, hash round-trips,
 *     status → key/badge mappings).
 *  2. Static integrity of the presentation layer: app-main.js must only talk
 *     to window.aios and the pure modules, must never use fetch/require/
 *     child_process/fs/shell, and must not inject user data via innerHTML.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const RENDERER = join(import.meta.dirname, "..", "renderer");
const read = (name) => readFileSync(join(RENDERER, name), "utf8");

/** Run a renderer JS file in a fresh VM context that captures AIOS_* globals. */
function loadModule(file, extraGlobals = {}) {
  const context = {
    console,
    globalThis: null,
    navigator: { language: "en-US" },
    ...extraGlobals,
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read(file), context, { filename: file });
  return context;
}

function localeKeys(context) {
  return Object.keys(context.AIOS_LOCALES.en).sort();
}

function collectKeys(localeName, context) {
  return Object.keys(context.AIOS_LOCALES[localeName]).sort();
}

function tCallsInAppMain() {
  const src = read("app-main.js");
  const matches = [...src.matchAll(/(?<![A-Za-z])t\("([^"]+)"/g)].map((m) => m[1]);
  return [...new Set(matches)].sort();
}

describe("renderer — i18n runtime", () => {
  const sharedLocales = {};
  const ctx = loadModule("lib/i18n.js", { AIOS_LOCALES: sharedLocales });
  loadModule("locales/en.js", { AIOS_LOCALES: sharedLocales });
  for (const file of ["locales/ar.js", "locales/fr.js", "locales/es.js", "locales/it.js"]) {
    loadModule(file, { AIOS_LOCALES: sharedLocales });
  }

  it("exposes the supported language set and direction rules", () => {
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.AIOSI18N.LOCALES)), ["en", "ar", "fr", "es", "it"]);
    assert.equal(ctx.AIOSI18N.isSupported("en"), true);
    assert.equal(ctx.AIOSI18N.isSupported("xx"), false);
    assert.equal(ctx.AIOSI18N.isRtl("ar"), true);
    assert.equal(ctx.AIOSI18N.isRtl("en"), false);
    assert.equal(ctx.AIOSI18N.dirFor("ar"), "rtl");
  });

  it("every locale defines exactly the same key set as en (parity)", () => {
    const expected = localeKeys(ctx);
    for (const locale of ["ar", "fr", "es", "it"]) {
      const actual = collectKeys(locale, ctx);
      const missing = expected.filter((k) => !actual.includes(k));
      const extra = actual.filter((k) => !expected.includes(k));
      assert.deepEqual(missing, [], `${locale} missing keys`);
      assert.deepEqual(extra, [], `${locale} has undocumented keys`);
    }
  });

  it("every t() call in app-main.js resolves to a real key in every locale", () => {
    const expected = localeKeys(ctx);
    for (const key of tCallsInAppMain()) {
      assert.ok(expected.includes(key), `app-main.js uses "${key}" which is not defined in locales`);
    }
  });

  it("createI18n falls back to en for unknown languages and interpolates", () => {
    const i18n = ctx.AIOSI18N.createI18n("zz");
    assert.equal(i18n.getLang(), "en");
    assert.equal(i18n.t("lang.name"), "English");
    assert.equal(i18n.t("no.such.key"), "no.such.key");
    assert.equal(i18n.t("dash.providersUp", {}), String(ctx.AIOS_LOCALES.en["dash.providersUp"]));
    assert.equal(i18n.setLang("ar"), true);
    assert.equal(i18n.isRtl(), true);
    assert.equal(i18n.dir(), "rtl");
  });

  it("formats numbers and durations without inventing values", () => {
    const i18n = ctx.AIOSI18N.createI18n("en");
    assert.equal(i18n.duration(null), "—");
    assert.equal(i18n.duration(undefined), "—");
    assert.equal(typeof i18n.number(1200), "string");
    assert.match(i18n.duration(45_000), /45/);
  });
});

describe("renderer — router", () => {
  const ctx = loadModule("lib/router.js");
  const R = ctx.AIOS_ROUTER;

  it("registers every Control Center screen in groups", () => {
    const expected = ["dashboard", "tasks", "agents", "command", "providers", "accounts", "models", "quota", "local-models", "monitor", "graph", "audit", "memory", "failures", "doctor", "settings"];
    assert.deepEqual(JSON.parse(JSON.stringify(R.SCREEN_IDS)), expected);
    const groups = JSON.parse(JSON.stringify(R.GROUPS)).map((g) => g.id);
    assert.deepEqual(groups, ["overview", "workspace", "infrastructure", "observability", "system"]);
  });

  it("parses hash URLs into screens and params, falling back to dashboard", () => {
    const parsed = R.parseHash("#tasks?task=task_abc");
    assert.equal(parsed.screen, "tasks");
    assert.equal(parsed.params && parsed.params.task, "task_abc");
    const fallback = R.parseHash("#nope");
    assert.equal(fallback.screen, "dashboard");
    assert.equal(R.parseHash("").screen, "dashboard");
    assert.equal(R.parseHash("#audit").screen, "audit");
  });

  it("round-trips urlFor <-> parseHash", () => {
    const url = R.urlFor("tasks", { task: "task_123" });
    assert.equal(url, "#tasks?task=task_123");
    const parsed = R.parseHash(url);
    assert.equal(parsed.screen, "tasks");
    assert.equal(parsed.params.task, "task_123");
  });

  it("maps screens to title keys", () => {
    assert.equal(R.screenTitleKey("tasks"), "nav.tasks");
    assert.equal(R.groupTitleKey("observability"), "nav.observability");
  });

  it("mode filtering is additive: the full registry stays intact and every screen is classified", () => {
    const all = JSON.parse(JSON.stringify(R.screensForMode("developer")));
    assert.deepEqual(all, ["dashboard", "tasks", "agents", "command", "providers", "accounts", "models", "quota", "local-models", "monitor", "graph", "audit", "memory", "failures", "doctor", "settings"]);
    const normal = JSON.parse(JSON.stringify(R.screensForMode("normal")));
    assert.deepEqual(normal, ["dashboard", "tasks", "agents", "command", "settings"]);
    for (const id of R.SCREEN_IDS) {
      assert.ok(R.screenMode(id) === "normal" || R.screenMode(id) === "developer", `${id} has a valid mode`);
      assert.equal(R.canShow(id, "developer"), true, `${id} visible in developer mode`);
    }
    assert.equal(R.canShow("monitor", "normal"), false);
    assert.equal(R.canShow("monitor", "developer"), true);
    assert.equal(R.canShow("dashboard", "normal"), true);
    assert.equal(R.isMode("normal"), true);
    assert.equal(R.isMode("developer"), true);
    assert.equal(R.isMode("wat"), false);
    assert.equal(R.DEFAULT_MODE, "normal");
    assert.deepEqual(JSON.parse(JSON.stringify(R.screensForMode("bogus"))), JSON.parse(JSON.stringify(R.screensForMode("normal"))), "unknown mode falls back to normal");
  });
});

describe("renderer — formatter", () => {
  const ctx = loadModule("lib/format.js");
  const F = ctx.AIOS_FORMAT;

  it("maps Core task statuses to status.* keys (translation-only renaming)", () => {
    assert.equal(F.taskStatusKey("running"), "status.running");
    assert.equal(F.taskStatusKey("completed"), "status.completed");
    assert.equal(F.taskStatusKey("blocked"), "status.blocked");
    assert.equal(F.taskStatusKey("corrupted"), "status.corrupted");
    assert.equal(F.taskStatusKey("something-else"), "status.unknown");
    assert.equal(F.taskStatusKey(""), "status.unknown");
  });

  it("badge classes stay honest: unknown values never map to ok", () => {
    assert.equal(F.badgeClass("completed"), "ok");
    assert.equal(F.badgeClass("running"), "warn");
    assert.equal(F.badgeClass("failed"), "bad");
    assert.equal(F.badgeClass("something-else"), "unknown");
  });

  it("provider/auth/policy/quota keys map to existing i18n keys", () => {
    assert.equal(F.providerOperationalKey("available"), "providers.operational.available");
    assert.equal(F.authKey("oauth"), "providers.auth.oauth");
    assert.equal(F.policyKey("ALLOWED"), "providers.policy.ALLOWED");
    assert.equal(F.quotaSourceKey("api"), "quota.api");
    assert.equal(F.capabilityKey("tools"), "models.cap.tools");
  });

  it("workflow status keys map correctly", () => {
    assert.equal(F.workflowStatusKey("pending"), "status.pending");
    assert.equal(F.workflowStatusKey("running"), "status.running");
    assert.equal(F.workflowStatusKey("paused"), "status.paused");
    assert.equal(F.workflowStatusKey("completed"), "status.completed");
    assert.equal(F.workflowStatusKey("failed"), "status.failed");
    assert.equal(F.workflowStatusKey("cancelled"), "status.cancelled");
    assert.equal(F.workflowStatusKey("unknown"), "status.unknown");
  });

  it("step status keys map correctly", () => {
    assert.equal(F.stepStatusKey("pending"), "status.pending");
    assert.equal(F.stepStatusKey("running"), "status.running");
    assert.equal(F.stepStatusKey("completed"), "status.completed");
    assert.equal(F.stepStatusKey("failed"), "status.failed");
    assert.equal(F.stepStatusKey("skipped"), "status.skipped");
    assert.equal(F.stepStatusKey("cancelled"), "status.cancelled");
    assert.equal(F.stepStatusKey("unknown"), "status.pending");
  });

  it("badgeClass maps paused and cancelled to warn (never ok)", () => {
    assert.equal(F.badgeClass("paused"), "warn");
    assert.equal(F.badgeClass("cancelled"), "warn");
    assert.equal(F.badgeClass("completed"), "ok");
    assert.equal(F.badgeClass("running"), "warn");
    assert.equal(F.badgeClass("failed"), "bad");
  });
});

describe("renderer — chart geometry", () => {
  const ctx = loadModule("lib/chart.js");
  const CH = ctx.AIOS_CHART;

  it("quotaPercent stays honest: unknown data or non-positive limits are null", () => {
    assert.equal(CH.quotaPercent(100, 1000), 90);
    assert.equal(CH.quotaPercent(100, 100), 0);
    assert.equal(CH.quotaPercent(0, 100), 100);
    assert.equal(CH.quotaPercent(150, 100), 0);
    assert.equal(CH.quotaPercent(5, 100), 95);
    assert.equal(CH.quotaPercent(null, 100), null);
    assert.equal(CH.quotaPercent(10, null), null);
    assert.equal(CH.quotaPercent(10, 0), null);
    assert.equal(CH.quotaPercent(10, -5), null);
    assert.equal(CH.quotaPercent("10", 100), null);
  });

  it("activityBuckets groups ISO timestamps into the last 7 local days, 0 for empty days", () => {
    const now = new Date(2026, 7, 4, 12, 0, 0); // Aug 4 2026, noon local
    const timestamps = [
      new Date(2026, 7, 2, 9, 0, 0).toISOString(),
      new Date(2026, 7, 2, 18, 0, 0).toISOString(),
      new Date(2026, 7, 4, 8, 0, 0).toISOString(),
      "not-a-date",
    ];
    const buckets = CH.activityBuckets(timestamps, 7, now);
    assert.equal(buckets.length, 7);
    assert.equal(buckets[0].key, "2026-07-29");
    assert.equal(buckets[0].count, 0);
    assert.equal(buckets[4].key, "2026-08-02");
    assert.equal(buckets[4].count, 2);
    assert.equal(buckets[6].key, "2026-08-04");
    assert.equal(buckets[6].count, 1);
    const total = buckets.reduce((sum, b) => sum + b.count, 0);
    assert.equal(total, 3);
  });

  it("barLayout fits the box and never overflows", () => {
    const { bars, max } = CH.barLayout([2, 5, 1, 0], 320, 96, 8);
    assert.equal(max, 5);
    assert.equal(bars.length, 4);
    for (const bar of bars) {
      assert.ok(bar.w > 0);
      assert.ok(bar.x >= 0 && bar.x + bar.w <= 320);
      assert.ok(bar.y >= 0 && bar.y + bar.h <= 96);
    }
    assert.equal(bars[1].h, 96);
    assert.equal(bars[3].h, 0);
    const empty = CH.barLayout([], 320, 96, 8);
    assert.equal(empty.bars.length, 0);
    assert.equal(empty.max, 0);
  });
});

describe("renderer — app-main.js static integrity", () => {
  const src = read("app-main.js");

  it("only talks to window.aios and the pure renderer globals", () => {
    const forbidden = ["fetch(", "XMLHttpRequest", "WebSocket", "require(", "child_process", "node:fs", "node:child_process"];
    for (const token of forbidden) {
      assert.ok(!src.includes(token), `app-main.js must not use ${token}`);
    }
    const aiosUsages = [...src.matchAll(/window\.aios\.[a-zA-Z]+/g)].map((m) => m[0]);
    const aiosAlias = [...src.matchAll(/aios\.[a-zA-Z]+/g)].length;
    assert.ok(src.includes("const aios = window.aios"), "app-main.js must grab window.aios");
    assert.ok(aiosUsages.length >= 1 || aiosAlias > 10, "app-main.js must drive the app through window.aios");
    for (const global of ["AIOSI18N", "AIOS_ROUTER", "AIOS_FORMAT", "AIOS_ICONS", "AIOS_LOCALES"]) {
      assert.ok(!src.includes(`import ${global}`) && !src.includes(`require("${global}`), `no module imports for ${global}`);
    }
  });

  it("never injects data into innerHTML — only static icon markup", () => {
    for (const line of src.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("/*")) continue;
      if (!trimmed.includes("innerHTML")) continue;
      assert.ok(
        trimmed.includes("ICONS[") || trimmed.includes("ICONS."),
        `innerHTML must only render static icons: ${trimmed}`
      );
    }
  });

  it("every screen has a rendering branch", () => {
    for (const screen of ["dashboard", "tasks", "agents", "command", "providers", "accounts", "models", "quota", "local-models", "monitor", "graph", "audit", "memory", "failures", "doctor", "settings"]) {
      assert.ok(src.includes(`case "${screen}"`), `renderScreen must handle ${screen}`);
    }
  });

  it("uses no hardcoded UI strings outside t() for user-facing labels", () => {
    const en = read("locales/en.js");
    const suspicious = [];
    for (const line of src.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.includes('"')) continue;
      if (/^\s*\/\//.test(trimmed)) continue;
      const strings = [...trimmed.matchAll(/"([A-Z][a-zA-Z]+ [a-zA-Z]+ [A-Za-z ,'()\-]{3,})"/g)].map((m) => m[1]);
      for (const value of strings) {
        const keyLike = value.toLowerCase().replace(/ /g, "");
        if (en.includes(`"${keyLike}`)) continue;
        suspicious.push(trimmed);
      }
    }
    assert.deepEqual(suspicious, [], "UI strings should come from t(), not literals");
  });

  it("the renderer maps every backend error code to a tone and a locale key (no silent drift)", () => {
    const BACKEND_CODES = [
      "VALIDATION_FAILED", "NOT_FOUND", "CORRUPTED", "TASK_BUSY", "AUTH", "RATE_LIMIT",
      "TIMEOUT", "NETWORK_ERROR", "PROVIDER_ERROR", "QUOTA_EXHAUSTED", "POLICY_BLOCK",
      "MODEL_UNAVAILABLE", "INVALID_REQUEST", "MALFORMED", "CONTEXT_TOO_LARGE",
      "UNSUPPORTED", "INTERNAL", "UNKNOWN",
    ];
    const en = read("locales/en.js");
    const mapStart = src.indexOf("const ERROR_KINDS = {");
    assert.ok(mapStart !== -1, "ERROR_KINDS exists");
    const mapBlock = src.slice(mapStart, src.indexOf("};", mapStart));
    for (const code of BACKEND_CODES) {
      assert.ok(mapBlock.includes(`${code}:`), `ERROR_KINDS covers ${code}`);
      const key = `error.${code.toLowerCase()}`;
      assert.ok(en.includes(`"${key}"`), `locale defines ${key}`);
    }
    const legacy = ["AUTH_ERROR", "MALFORMED_RESPONSE", "UNKNOWN_ERROR"];
    for (const code of legacy) {
      assert.ok(!mapBlock.includes(`${code}:`), `legacy renderer-only code ${code} is gone`);
    }
  });

  it("contains no double-encoded mojibake sequences", () => {
    for (const line of src.split("\n")) {
      assert.ok(!/â€|Â·/u.test(line), `mojibake in line: ${line}`);
    }
  });

  it("polling respects the persisted refresh interval", () => {
    assert.ok(src.includes('localStorage.getItem(STORAGE_REFRESH)'));
    assert.ok(src.includes('localStorage.getItem(STORAGE_LANG)'));
    assert.ok(src.includes('localStorage.getItem(STORAGE_THEME)'));
  });
});

describe("renderer — first-run setup overlay", () => {
  const html = read("index.html");
  const src = read("app-main.js");

  const REQUIRED_IDS = [
    "setup-overlay",
    "setup-title",
    "setup-subtitle",
    "setup-providers",
    "setup-local",
    "setup-privacy",
    "setup-storage",
    "setup-test",
    "setup-save",
    "setup-skip",
    "setup-errors",
  ];

  it("index.html ships the overlay with every element the renderer drives, hidden by default", () => {
    for (const id of REQUIRED_IDS) {
      assert.ok(html.includes(`id="${id}"`), `overlay needs #${id}`);
    }
    const overlayLine = html.split("\n").find((line) => line.includes('id="setup-overlay"'));
    assert.ok(overlayLine && overlayLine.includes("hidden"), "overlay starts hidden");
    assert.ok(html.includes('aria-modal="true"'), "overlay is a modal dialog");
  });

  it("every cloud provider and local runtime has a render row and a locale name", () => {
    const en = read("locales/en.js");
    for (const provider of ["gemini", "openai", "anthropic", "openrouter", "mistral", "deepseek", "groq"]) {
      assert.ok(src.includes(`setup.provider.${provider}`) || src.includes("SETUP_CLOUD_IDS"), `provider ${provider} rendered dynamically`);
      assert.ok(en.includes(`"setup.provider.${provider}"`), `locale name for ${provider}`);
    }
    for (const runtime of ["ollama", "lmstudio"]) {
      assert.ok(en.includes(`"setup.local.${runtime}"`), `locale name for ${runtime}`);
    }
  });

  it("provider fields are masked password inputs with show/hide/clear controls", () => {
    assert.ok(src.includes('input.type = "password"'), "fields start masked");
    assert.ok(src.includes('"text"') || src.includes('input.type === "text"'), "show toggle reveals");
    assert.ok(src.includes('setup.show'), "show control exists");
    assert.ok(src.includes('setup.clear'), "clear control exists");
    assert.ok(src.includes('input.value = ""'), "clear empties the field");
    assert.ok(!src.includes("setup.maskedPlaceholder") || src.includes("t(\"setup.maskedPlaceholder\")"), "masked placeholder comes from t()");
  });

  it("keys are never written into the DOM except as masked input values", () => {
    const setupStart = src.indexOf("First-run setup overlay");
    const setupEnd = src.indexOf("/* ---------------------------------------------------------------- */", setupStart + 1);
    const section = src.slice(setupStart, setupEnd > setupStart ? setupEnd : src.length);
    for (const line of section.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("/*")) continue;
      if (!trimmed.includes("input.value") && !trimmed.includes("textContent =")) continue;
      assert.ok(
        trimmed.includes("input.value") || trimmed.includes("t("),
        `value-bearing DOM writes must come from user input or t(): ${trimmed}`
      );
    }
    assert.ok(!/innerHTML\s*=\s*[^;]*\$\{/u.test(src), "no template injection via innerHTML");
  });

  it("the setup overlay opens on first launch and closes only via save or skip", () => {
    assert.ok(src.includes("aios.setupStatus()"), "renderer asks for setup status");
    assert.ok(src.includes("if (status && !status.completed) openSetupOverlay(status)"), "first launch opens the overlay");
    assert.ok(src.includes("aios.setupSave(collectSetupInputs(), { skip: false })"), "save writes through the IPC contract");
    assert.ok(src.includes("aios.setupSave([], { skip: true })"), "skip marks completion without storing anything");
    assert.ok(src.includes("classList.add(\"hidden\")"), "closing hides the overlay");
  });

  it("connection test results show ok/failed per provider and never echo the entered value", () => {
    assert.ok(src.includes("aios.setupConnections(collectSetupInputs())"), "test button drives the connections probe");
    assert.ok(src.includes('check.status === "ok"'), "ok results rendered");
    assert.ok(src.includes("setup.check.failed"), "failed results rendered with a translated label");
    assert.ok(!src.includes("apiKey") || src.includes("collectSetupInputs"), "the entered value only travels to the IPC call");
  });
});
