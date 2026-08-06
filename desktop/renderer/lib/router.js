/* AI OS Desktop — navigation model (pure, no DOM dependency).
 *
 * The single source of truth for the screen registry and sidebar grouping.
 * Hash URLs are parsed into { screen, params }. Testable headlessly.
 */
(function (global) {
  "use strict";

  const GROUPS = [
    { id: "overview", screens: ["dashboard", "jarvis"] },
    { id: "workspace", screens: ["tasks", "agents", "command"] },
    { id: "infrastructure", screens: ["providers", "accounts", "models", "quota", "local-models"] },
    { id: "observability", screens: ["monitor", "graph", "audit", "memory", "failures"] },
    { id: "system", screens: ["doctor", "settings"] },
  ];

  const DEFAULT_SCREEN = "dashboard";

  /* Every screen belongs to a mode. "normal" screens form the everyday
   * Control Center; "developer" screens are power features. The registry
   * stays complete in both modes — the mode only filters what is exposed. */
  const MODES = ["normal", "developer"];

  const DEFAULT_MODE = "normal";

  const SCREEN_MODES = {
    dashboard: "normal",
    jarvis: "normal",
    tasks: "normal",
    agents: "normal",
    command: "normal",
    providers: "developer",
    accounts: "developer",
    models: "developer",
    quota: "developer",
    "local-models": "developer",
    monitor: "developer",
    graph: "developer",
    audit: "developer",
    memory: "developer",
    failures: "developer",
    doctor: "developer",
    settings: "normal",
  };

  const SCREENS = GROUPS.flatMap((group) => group.screens.map((id) => ({ id, group: group.id, mode: SCREEN_MODES[id] || "normal" })));

  const SCREEN_IDS = SCREENS.map((screen) => screen.id);

  function isMode(value) {
    return MODES.includes(value);
  }

  function screenMode(screen) {
    return SCREEN_MODES[screen] || "normal";
  }

  function screensForMode(mode) {
    const m = isMode(mode) ? mode : DEFAULT_MODE;
    return SCREENS.filter((screen) => m === "developer" || screen.mode === "normal").map((screen) => screen.id);
  }

  function canShow(screen, mode) {
    const m = isMode(mode) ? mode : DEFAULT_MODE;
    return m === "developer" || screenMode(screen) === "normal";
  }

  function groupFor(screen) {
    return GROUPS.find((group) => group.screens.includes(screen)) ?? null;
  }

  function groupKey(screen) {
    return groupFor(screen)?.id ?? null;
  }

  function isScreen(value) {
    return SCREEN_IDS.includes(value);
  }

  function screenTitleKey(screen) {
    return `nav.${screen}`;
  }

  function groupTitleKey(group) {
    return `nav.${group}`;
  }

  /**
   * Parse a hash fragment like "#tasks?task=task_abc" into
   * { screen, params }. Unknown screens fall back to the default.
   */
  function parseHash(hash) {
    const raw = (hash || "").replace(/^#/, "");
    const queryIndex = raw.indexOf("?");
    const path = (queryIndex === -1 ? raw : raw.slice(0, queryIndex)).replace(/^\/+/, "");
    let params = {};
    if (queryIndex !== -1) {
      params = Object.fromEntries(
        raw
          .slice(queryIndex + 1)
          .split("&")
          .filter(Boolean)
          .map((pair) => {
            const eq = pair.indexOf("=");
            return eq === -1 ? [pair, ""] : [pair.slice(0, eq), decodeURIComponent(pair.slice(eq + 1))];
          })
      );
    }
    return { screen: isScreen(path) ? path : DEFAULT_SCREEN, params };
  }

  function urlFor(screen, params) {
    const base = `#${screen}`;
    if (!params) return base;
    const query = Object.entries(params)
      .filter(([, value]) => value !== undefined && value !== null && value !== "")
      .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
      .join("&");
    return query ? `${base}?${query}` : base;
  }

  global.AIOS_ROUTER = { GROUPS, SCREENS, DEFAULT_SCREEN, MODES, DEFAULT_MODE, SCREEN_IDS, screenMode, screensForMode, canShow, isMode, groupFor, groupKey, isScreen, screenTitleKey, groupTitleKey, parseHash, urlFor };
})(globalThis);