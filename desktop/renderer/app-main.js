/**
 * AI OS Desktop — Control Center renderer (main).
 *
 * The untrusted presentation layer. Talks ONLY to window.aios (the explicit
 * preload surface) and to the pure renderer modules (lib/*, locales/*).
 * No Core imports, no Node APIs, no fetch. All values are rendered via
 * textContent (no innerHTML injection of untrusted data). Every error is a
 * structured classified error shown in the banner. Secrets never reach this
 * layer — only configured/connected/enabled states are displayed.
 */

"use strict";

/* eslint-disable no-undef */
(() => {
  const aios = window.aios;
  const R = window.AIOS_ROUTER;
  const F = window.AIOS_FORMAT;
  const C = window.AIOS_CHART;
  const ICONS = window.AIOS_ICONS;

  const $ = (id) => document.getElementById(id);
  const STORAGE_LANG = "aios-lang";
  const STORAGE_THEME = "aios-theme";
  const STORAGE_REFRESH = "aios-refresh-seconds";
  const STORAGE_MODE = "aios-mode";

  /* ---------------------------------------------------------------- */
  /* i18n + theme + refresh                                            */
  /* ---------------------------------------------------------------- */

  function detectBrowserLang() {
    const tag = (navigator.language || "en").split("-")[0].toLowerCase();
    return window.AIOSI18N.isSupported(tag) ? tag : "en";
  }

  let lang = localStorage.getItem(STORAGE_LANG) || detectBrowserLang();
  if (!window.AIOSI18N.isSupported(lang)) lang = "en";
  const i18n = window.AIOSI18N.createI18n(lang);
  const t = (key, params) => i18n.t(key, params);

  let theme = localStorage.getItem(STORAGE_THEME) || "dark";

  function applyTheme() {
    document.documentElement.classList.toggle("light", theme === "light");
    const btn = $("tb-theme");
    if (btn) btn.innerHTML = ICONS[theme === "light" ? "moon" : "sun"] || "";
  }

  let refreshSeconds = 8;
  const savedRefresh = parseInt(localStorage.getItem(STORAGE_REFRESH) || "", 10);
  if (Number.isFinite(savedRefresh) && savedRefresh >= 2 && savedRefresh <= 120) refreshSeconds = savedRefresh;

  function persistRefresh() {
    localStorage.setItem(STORAGE_REFRESH, String(refreshSeconds));
  }

  let mode = R.isMode(localStorage.getItem(STORAGE_MODE)) ? localStorage.getItem(STORAGE_MODE) : R.DEFAULT_MODE;

  function setMode(next) {
    if (!R.isMode(next)) next = R.DEFAULT_MODE;
    if (next === mode) return;
    mode = next;
    localStorage.setItem(STORAGE_MODE, mode);
    document.documentElement.dataset.mode = mode;
    buildNav();
    syncNavActive();
    if (!R.canShow(currentScreen, mode)) navigate(R.DEFAULT_SCREEN);
    else renderScreen().catch(() => {});
    renderPalette();
    updateModeButton();
  }

  function updateModeButton() {
    const btn = $("tb-mode");
    if (!btn) return;
    btn.replaceChildren();
    const iconSpan = document.createElement("span");
    iconSpan.className = "tb-mode-icon";
    iconSpan.innerHTML = ICONS[mode === "developer" ? "cpu" : "layers"] || "";
    btn.appendChild(iconSpan);
    const sw = document.createElement("span");
    sw.className = "switch switch-inline";
    sw.setAttribute("aria-hidden", "true");
    sw.appendChild(el("span", "switch-track"));
    sw.appendChild(el("span", "switch-thumb"));
    btn.appendChild(sw);
    btn.appendChild(document.createTextNode(t(mode === "developer" ? "mode.developer" : "mode.normal")));
    btn.title = t(mode === "developer" ? "mode.toNormal" : "mode.toDeveloper");
    btn.setAttribute("aria-label", t(mode === "developer" ? "mode.toNormal" : "mode.toDeveloper"));
  }

  /* ---------------------------------------------------------------- */
  /* DOM helpers                                                        */
  /* ---------------------------------------------------------------- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function icon(name) {
    const span = document.createElement("span");
    span.className = "nav-icon";
    span.innerHTML = ICONS[name] || "";
    return span;
  }

  const SVG_NS = "http://www.w3.org/2000/svg";

  function svgEl(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const key of Object.keys(attrs || {})) node.setAttribute(key, String(attrs[key]));
    return node;
  }

  function badge(kind, label) {
    const span = el("span", `badge ${kind}`);
    span.appendChild(el("span", "badge-dot"));
    span.appendChild(document.createTextNode(label));
    return span;
  }

  function statusBadge(status) {
    return badge(F.badgeClass(status), t(F.taskStatusKey(status)));
  }

  function integrityBadge(state) {
    const kind = state === "VALID" ? "ok" : state === "INVALID" ? "bad" : "unknown";
    const label = t(`audit.integrity.${String(state).toLowerCase()}`);
    return badge(kind, label);
  }

  function td(text) {
    const cell = document.createElement("td");
    cell.textContent = text;
    return cell;
  }

  function tdCell(node) {
    const cell = document.createElement("td");
    cell.appendChild(node);
    return cell;
  }

  function th(text) {
    const cell = document.createElement("th");
    cell.textContent = text;
    return cell;
  }

  function loadingCell() {
    const cell = td("");
    cell.appendChild(el("span", "spin"));
    cell.appendChild(document.createTextNode(" "));
    cell.appendChild(document.createTextNode(t("empty.loading")));
    return cell;
  }

  function loadingRow(colspan) {
    const tr = document.createElement("tr");
    const cell = loadingCell();
    cell.colSpan = colspan;
    tr.appendChild(cell);
    return tr;
  }

  function loadingInline() {
    const node = el("div", "empty-inline");
    node.appendChild(el("span", "spin"));
    node.appendChild(document.createTextNode(" "));
    node.appendChild(document.createTextNode(t("empty.loading")));
    return node;
  }

  function stateBox(iconName, title, hint, actionNode) {
    const box = el("div", "state-box");
    const iconWrap = el("div", "state-icon");
    iconWrap.innerHTML = ICONS[iconName] || "";
    box.appendChild(iconWrap);
    box.appendChild(el("div", "state-title", title));
    if (hint) box.appendChild(el("div", "state-hint", hint));
    if (actionNode) {
      const wrap = el("div", "state-action");
      wrap.appendChild(actionNode);
      box.appendChild(wrap);
    }
    return box;
  }

  function sectionTitle(iconName, label) {
    const div = el("div", "section-title");
    div.appendChild(icon(iconName));
    div.appendChild(el("span", null, label));
    return div;
  }

  function fmtTime(value) {
    return value ? i18n.dateTime(value) : t("common.never");
  }

  /* ---------------------------------------------------------------- */
  /* Errors + banner                                                    */
  /* ---------------------------------------------------------------- */

  function showError(error) {
    const banner = $("banner");
    const kind = errorKind(error);
    banner.classList.toggle("warn-tone", kind.tone === "warn");
    banner.replaceChildren();
    banner.appendChild(icon("alert"));
    banner.appendChild(el("span", "err-chip", kind.code));
    banner.appendChild(el("span", "err-label", t(kind.labelKey)));
    banner.appendChild(el("span", "err-message", (error && error.message) ? String(error.message) : String(error)));
    const dismiss = el("button", "err-dismiss", t("common.close"));
    dismiss.type = "button";
    dismiss.addEventListener("click", clearError);
    banner.appendChild(dismiss);
    banner.classList.remove("hidden");
  }

  function clearError() {
    $("banner").classList.add("hidden");
  }

  /* ---------------------------------------------------------------- */
  /* Navigation                                                         */
  /* ---------------------------------------------------------------- */

  let currentScreen = R.DEFAULT_SCREEN;
  let currentParams = {};
  let renderSeq = 0;

  function buildNav() {
    const nav = $("nav");
    nav.replaceChildren();
    for (const group of R.GROUPS) {
      const visible = group.screens.filter((screen) => R.canShow(screen, mode));
      if (visible.length === 0) continue;
      nav.appendChild(el("div", "nav-group-label", t(R.groupTitleKey(group.id))));
      for (const screen of visible) {
        const a = document.createElement("a");
        a.href = `#${screen}`;
        a.dataset.screen = screen;
        a.appendChild(icon(ICON_BY_SCREEN[screen] || "dot"));
        a.appendChild(el("span", "nav-label", t(R.screenTitleKey(screen))));
        a.addEventListener("click", () => {
          currentParams = {};
        });
        nav.appendChild(a);
      }
    }
  }

  const ICON_BY_SCREEN = {
    dashboard: "dashboard",
    jarvis: "shield",
    tasks: "tasks",
    agents: "agents",
    command: "command",
    providers: "providers",
    accounts: "key",
    models: "models",
    quota: "quota",
    "local-models": "cpu",
    monitor: "activity",
    graph: "graph",
    audit: "audit",
    memory: "memory",
    failures: "failures",
    doctor: "doctor",
    settings: "settings",
  };

  function syncNavActive() {
    for (const link of document.querySelectorAll("#nav a")) {
      link.classList.toggle("active", link.dataset.screen === currentScreen);
    }
  }

  function setPageTitle() {
    const title = t(R.screenTitleKey(currentScreen));
    const subtitleKey = `${currentScreen}.subtitle`;
    $("topbar-title").textContent = title;
    $("topbar-subtitle").textContent = i18n.has(subtitleKey) ? t(subtitleKey) : "";
    const screen = $(`screen-${currentScreen}`);
    if (screen) {
      screen.querySelector(".screen-head h2").textContent = title;
      screen.querySelector(".screen-sub").textContent = $("topbar-subtitle").textContent;
    }
  }

  function showScreen(screen, params) {
    if (!R.canShow(screen, mode)) {
      screen = R.DEFAULT_SCREEN;
      params = {};
    }
    currentScreen = screen;
    currentParams = params || {};
    for (const id of R.SCREEN_IDS) {
      const section = $(`screen-${id}`);
      if (section) section.classList.toggle("hidden", id !== screen);
    }
    syncNavActive();
    setPageTitle();
    const content = $("content");
    content.scrollTop = 0;
    renderScreen();
    if (currentParams.task) openInspector(currentParams.task);
  }

  function navigate(screen, params) {
    location.hash = R.urlFor(screen, params);
  }

  function onHashChange() {
    const parsed = R.parseHash(location.hash);
    showScreen(parsed.screen, parsed.params);
  }

  /* ---------------------------------------------------------------- */
  /* Rendering dispatch                                                 */
  /* ---------------------------------------------------------------- */

  function renderScreen() {
    clearError();
    const seq = ++renderSeq;
    switch (currentScreen) {
      case "dashboard": return renderDashboard(seq);
      case "tasks": return renderTasks(seq);
      case "agents": return renderAgents(seq);
      case "command": return renderCommand(seq);
      case "providers": return renderProviders(seq);
      case "accounts": return renderAccounts(seq);
      case "models": return renderModels(seq);
      case "quota": return renderQuota(seq);
      case "local-models": return renderLocalModels(seq);
      case "monitor": return renderMonitor(seq);
      case "graph": return renderGraph(seq);
      case "audit": return renderAudit(seq);
      case "memory": return renderMemory(seq);
      case "failures": return renderFailures(seq);
      case "doctor": return renderDoctor(seq);
      case "settings": return renderSettings(seq);
      case "jarvis": return renderJarvis(seq);
      default: return Promise.resolve();
    }
  }

  function stale(seq) {
    return seq !== renderSeq;
  }

  /* ---------------------------------------------------------------- */
  /* Sidebar + topbar health                                            */
  /* ---------------------------------------------------------------- */

  async function pollHealth() {
    try {
      const status = await aios.systemStatus();
      const health = status.health === "healthy" ? "ok" : status.health === "degraded" ? "degraded" : "unknown";
      $("side-dot").className = `dot ${health === "degraded" ? "degraded" : health}`;
      $("side-label").textContent = t(`topbar.${status.health === "healthy" ? "healthy" : status.health === "degraded" ? "degraded" : "unknown"}`);
      $("side-count").textContent = `${status.tasks.length} ${t("topbar.activeTasks")}`;
      $("tb-dot").className = `dot ${health === "degraded" ? "degraded" : health}`;
      $("tb-health-label").textContent = t(`topbar.${status.health === "healthy" ? "healthy" : status.health === "degraded" ? "degraded" : "unknown"}`);
      const active = (status.workspace && typeof status.workspace.active === "number" ? status.workspace.active : 0);
      $("tb-active").textContent = `${active} ${t("topbar.activeTasks")}`;
    } catch {
      $("side-dot").className = "dot unknown";
      $("side-label").textContent = t("topbar.coreUnavailable");
      $("tb-dot").className = "dot unknown";
      $("tb-health-label").textContent = t("topbar.coreUnavailable");
    }
  }

  /* ---------------------------------------------------------------- */
  /* Dashboard                                                          */
  /* ---------------------------------------------------------------- */

  let doctorCache = { at: 0, value: null };

  async function latestDoctor() {
    if (doctorCache.value && Date.now() - doctorCache.at < 60000) return doctorCache.value;
    const result = await aios.runDoctor(false);
    doctorCache = { at: Date.now(), value: result };
    return result;
  }

  async function renderDashboard(seq) {
    const view = $("view-dashboard");
    view.replaceChildren(loadingInline());
    let status;
    let doctor = null;
    let localHealth = null;
    try {
      [status, doctor, localHealth] = await Promise.all([aios.systemStatus(), latestDoctor().catch(() => null), aios.localModelHealth().catch(() => null)]);
    } catch (error) {
      if (stale(seq)) return;
      view.replaceChildren(errorBox(error));
      return;
    }
    if (stale(seq)) return;

    const root = document.createDocumentFragment();

    /* Call-to-action row */
    const ctaRow = el("div", "dash-actions");
    ctaRow.appendChild(el("div", "dash-cta-note", t("command.subtitle")));
    const cta = el("button", "btn primary");
    cta.type = "button";
    cta.appendChild(icon("plus"));
    cta.appendChild(document.createTextNode(t("dash.cta")));
    cta.addEventListener("click", () => navigate("command"));
    ctaRow.appendChild(cta);
    root.appendChild(ctaRow);

    const available = status.providers.filter((p) => p.operational === "available").length;
    const doctorFail = doctor && doctor.checks ? doctor.checks.filter((c) => c.result === "FAIL").length : null;
    const localCount = localHealth && localHealth.length > 0 ? localHealth.reduce((sum, runtime) => sum + (runtime.running ? runtime.modelCount : 0), 0) : null;

    const stats = [
      { label: t("dash.core"), value: t(`topbar.${status.health === "healthy" ? "healthy" : status.health === "degraded" ? "degraded" : "unknown"}`), sub: `${t("dash.lastCheck")}: ${fmtTime(status.generatedAt)}`, kind: status.health === "healthy" ? "ok" : status.health === "degraded" ? "warn" : "unknown" },
      { label: t("dash.providersConnected"), value: `${available}/${status.providers.length}`, sub: "", kind: available === status.providers.length ? "ok" : "warn" },
      { label: t("dash.localModels"), value: localCount === null ? "—" : i18n.number(localCount), sub: "", kind: localCount !== null && localCount > 0 ? "ok" : "" },
      { label: t("dash.activeTasks"), value: num(status.workspace && status.workspace.active), sub: "", kind: "" },
      { label: t("dash.doctor"), value: doctorFail === null ? t("topbar.unknown") : doctorFail > 0 ? t("dash.doctorIssues", { n: doctorFail }) : t("dash.doctorOk"), sub: doctor && doctor.checks ? `${doctor.checks.length} ${t("common.checks")}` : "", kind: doctorFail === null ? "unknown" : doctorFail > 0 ? "warn" : "ok" },
      { label: t("dash.completed"), value: num(status.workspace && status.workspace.byStatus && status.workspace.byStatus.completed), sub: "", kind: "ok" },
      { label: t("dash.failed"), value: num(status.workspace && status.workspace.byStatus && status.workspace.byStatus.failed), sub: "", kind: (status.workspace && status.workspace.byStatus && status.workspace.byStatus.failed) > 0 ? "bad" : "" },
      { label: t("dash.interrupted"), value: num(status.workspace && status.workspace.interrupted), sub: "", kind: (status.workspace && status.workspace.interrupted) > 0 ? "warn" : "" },
      { label: t("dash.corrupted"), value: num(status.workspace && status.workspace.corrupted), sub: "", kind: (status.workspace && status.workspace.corrupted) > 0 ? "bad" : "" },
      { label: t("dash.orphaned"), value: num(status.workspace && status.workspace.orphanedRecords), sub: "", kind: (status.workspace && status.workspace.orphanedRecords) > 0 ? "warn" : "" },
    ];
    const strip = el("div", "stat-strip");
    for (const stat of stats) {
      const card = el("div", "stat");
      card.appendChild(el("div", "stat-label", stat.label));
      const value = el("div", `stat-value ${stat.kind}`);
      value.textContent = stat.value;
      card.appendChild(value);
      if (stat.sub) card.appendChild(el("div", "stat-sub", stat.sub));
      strip.appendChild(card);
    }
    root.appendChild(strip);

    if (status.warnings && status.warnings.length > 0) {
      const warnBox = el("div", "panel", "");
      warnBox.style.padding = "10px 14px";
      warnBox.style.marginTop = "10px";
      warnBox.appendChild(el("div", "section-title", t("common.warnings")));
      const list = el("ul", "limits");
      for (const warning of status.warnings) list.appendChild(el("li", null, warning));
      warnBox.appendChild(list);
      root.appendChild(warnBox);
    }

    const split = el("div", "split");
    split.style.marginTop = "18px";

    /* Provider health column */
    const provPanel = el("div", "panel");
    provPanel.style.padding = "14px 16px";
    const provHead = el("div", "section-title");
    provHead.appendChild(icon("providers"));
    provHead.appendChild(el("span", null, t("dash.providerHealth")));
    provPanel.appendChild(provHead);
    provPanel.appendChild(el("div", "stat-sub", `${available} ${t("dash.providersUp")} (${status.providers.length})`));
    const provList = el("div", "form", "");
    provList.style.gap = "6px";
    provList.style.marginTop = "8px";
    for (const provider of status.providers) {
      const row = el("div", "provider-mini");
      row.appendChild(el("span", "provider-name", provider.providerId));
      row.appendChild(badge(F.providerOperationalClass(provider.operational), t(F.providerOperationalKey(provider.operational))));
      row.appendChild(el("span", "provider-meta", `${provider.modelCount} ${t("providers.models")}`));
      provList.appendChild(row);
    }
    provPanel.appendChild(provList);
    split.appendChild(provPanel);

    /* Recent tasks column */
    const tasksPanel = el("div", "panel");
    tasksPanel.style.padding = "14px 16px";
    const tasksHead = el("div", "section-title");
    tasksHead.appendChild(icon("tasks"));
    tasksHead.appendChild(el("span", null, t("tasks.title")));
    tasksPanel.appendChild(tasksHead);
    const recentTasks = (status.tasks || []).slice(0, 5);
    if (recentTasks.length === 0) {
      tasksPanel.appendChild(el("div", "empty-inline", t("tasks.noTasks")));
    } else {
      const listEl = el("div", "event-list");
      for (const task of recentTasks) {
        const row = el("div", "event-item");
        row.style.cursor = "pointer";
        row.appendChild(statusBadge(task.status));
        const body = el("div", "ev-body");
        body.appendChild(el("div", "ev-event", task.objective || task.taskId));
        body.appendChild(el("div", "ev-meta", task.taskId));
        row.appendChild(body);
        row.addEventListener("click", () => openInspector(task.taskId));
        listEl.appendChild(row);
      }
      tasksPanel.appendChild(listEl);
      const viewAll = el("button", "btn ghost", t("dash.viewTasks"));
      viewAll.style.marginTop = "10px";
      viewAll.addEventListener("click", () => navigate("tasks"));
      tasksPanel.appendChild(viewAll);
    }
    split.appendChild(tasksPanel);
    root.appendChild(split);

    /* Quota + activity chart columns */
    const bottom = el("div", "split");
    bottom.style.marginTop = "18px";
    const quotaPanel = await loadQuotaPanel(seq);
    if (stale(seq)) return;
    const chartPanel = await loadActivityChart(seq);
    if (stale(seq)) return;
    bottom.appendChild(quotaPanel);
    bottom.appendChild(chartPanel);
    root.appendChild(bottom);

    /* Recent activity */
    root.appendChild(sectionTitle("activity", t("dash.recent")));
    const events = await loadRecentEvents(seq);
    if (stale(seq)) return;
    root.appendChild(events);

    view.replaceChildren(root);
  }

  async function loadQuotaPanel(seq) {
    const panel = el("div", "panel");
    panel.style.padding = "14px 16px";
    const head = el("div", "section-title");
    head.appendChild(icon("quota"));
    head.appendChild(el("span", null, t("dash.quotaNow")));
    panel.appendChild(head);
    let quota;
    try {
      quota = await aios.listQuota();
    } catch (error) {
      if (stale(seq)) return panel;
      panel.appendChild(errorBox(error));
      return panel;
    }
    if (stale(seq)) return panel;
    const list = el("div", "form", "");
    list.style.gap = "10px";
    list.style.marginTop = "8px";
    for (const q of quota) {
      const row = el("div", "quota-row");
      const top = el("div", "quota-top");
      top.appendChild(el("span", "provider-name", q.providerId));
      const used = C.quotaPercent(q.remainingRequests, q.requestsLimit);
      if (used === null) {
        top.appendChild(badge("unknown", t("quota.unknown")));
      } else {
        top.appendChild(el("span", "ev-meta", `${q.remainingRequests} ${t("quota.requests")} — ${used}% ${t("dash.used")}`));
      }
      row.appendChild(top);
      if (used === null) {
        row.appendChild(el("div", "quota-note", t("quota.noData")));
      } else {
        const track = el("div", "quota-track");
        const fill = el("div", `quota-fill${used >= 90 ? " high" : ""}`);
        fill.style.width = `${used}%`;
        track.appendChild(fill);
        row.appendChild(track);
      }
      list.appendChild(row);
    }
    panel.appendChild(list);
    return panel;
  }

  async function loadActivityChart(seq) {
    const panel = el("div", "panel");
    panel.style.padding = "14px 16px";
    const head = el("div", "section-title");
    head.appendChild(icon("activity"));
    head.appendChild(el("span", null, t("dash.chart")));
    panel.appendChild(head);
    try {
      const audit = await aios.readAudit({ limit: 200 });
      if (stale(seq)) return panel;
      const entries = audit.entries || [];
      const buckets = C.activityBuckets(entries.map((entry) => entry.timestamp), 7);
      const total = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
      if (total === 0) {
        panel.appendChild(el("div", "empty-inline", t("dash.chartEmpty")));
        return panel;
      }
      const layout = C.barLayout(buckets.map((bucket) => bucket.count), 320, 96, 8);
      const svg = svgEl("svg", { viewBox: "0 0 320 112", width: "100%", height: "112", role: "img", "aria-label": t("dash.chart") });
      for (let i = 0; i < layout.bars.length; i++) {
        const bar = layout.bars[i];
        const rect = svgEl("rect", { x: bar.x, y: bar.y, width: bar.w, height: Math.max(1, bar.h), rx: 2, class: "chart-bar" });
        const tip = svgEl("title", null);
        tip.textContent = `${buckets[i].label} — ${buckets[i].count}`;
        rect.appendChild(tip);
        svg.appendChild(rect);
        const label = svgEl("text", { x: bar.x + bar.w / 2, y: 106, "text-anchor": "middle", class: "chart-label" });
        label.textContent = buckets[i].label;
        svg.appendChild(label);
      }
      panel.appendChild(svg);
    } catch (error) {
      if (stale(seq)) return panel;
      panel.appendChild(errorBox(error));
    }
    return panel;
  }

  function num(value) {
    return typeof value === "number" ? i18n.number(value) : "—";
  }

  const LOCAL_MODEL_SUGGESTIONS = ["llama3.3", "qwen2.5-coder", "deepseek-r1", "phi4", "gemma3"];

  let pullTimer = null;

  function stopPullTimer() {
    if (pullTimer) {
      clearInterval(pullTimer);
      pullTimer = null;
    }
  }

  async function renderLocalModels(seq) {
    const view = $("view-local-models");
    view.replaceChildren(loadingInline());
    stopPullTimer();

    const root = document.createDocumentFragment();

    let health;
    try {
      health = await aios.localModelHealth();
    } catch (error) {
      if (stale(seq)) return;
      view.replaceChildren(errorBox(error));
      return;
    }
    if (stale(seq)) return;

    const runtimesPanel = el("div", "panel");
    runtimesPanel.style.padding = "14px 16px";
    const runtimesHead = el("div", "section-title");
    runtimesHead.appendChild(icon("cpu"));
    runtimesHead.appendChild(el("span", null, t("localModels.runtimes")));
    runtimesPanel.appendChild(runtimesHead);
    const anyRunning = health.some((runtime) => runtime.running);
    for (const runtime of health) {
      const row = el("div", "provider-mini");
      row.style.marginTop = "6px";
      row.appendChild(el("span", "provider-name", runtime.runtimeId));
      row.appendChild(badge(runtime.running ? "ok" : "bad", t(runtime.running ? "localModels.online" : "localModels.offline")));
      row.appendChild(el("span", "provider-meta", runtime.running ? `${runtime.modelCount} ${t("models.title")}` : runtime.detail));
      runtimesPanel.appendChild(row);
    }
    root.appendChild(runtimesPanel);

    if (!anyRunning) {
      root.appendChild(el("div", "empty-inline", t("localModels.noRuntime")));
      view.replaceChildren(root);
      return;
    }

    let models;
    try {
      models = await aios.listLocalModels();
    } catch (error) {
      if (stale(seq)) return;
      view.replaceChildren(errorBox(error));
      return;
    }
    if (stale(seq)) return;

    const installedPanel = el("div", "panel");
    installedPanel.style.padding = "14px 16px";
    installedPanel.style.marginTop = "14px";
    const head = el("div", "section-title");
    head.appendChild(icon("models"));
    head.appendChild(el("span", null, t("localModels.installed")));
    installedPanel.appendChild(head);
    const localBadge = el("span", "badge ok");
    localBadge.style.marginTop = "6px";
    localBadge.appendChild(el("span", "badge-dot"));
    localBadge.appendChild(document.createTextNode(t("localModels.localBadge")));
    installedPanel.appendChild(localBadge);

    if (models.length === 0) {
      installedPanel.appendChild(el("div", "empty-inline", t("localModels.installedEmpty")));
    } else {
      const table = el("table", "table");
      const thead = document.createElement("thead");
      const trHead = document.createElement("tr");
      trHead.appendChild(th(t("common.model")));
      trHead.appendChild(th(t("localModels.runtime")));
      trHead.appendChild(th(t("localModels.size")));
      trHead.appendChild(th(t("localModels.modified")));
      trHead.appendChild(th(t("common.actions")));
      thead.appendChild(trHead);
      table.appendChild(thead);
      const tbody = document.createElement("tbody");
      for (const model of models) {
        const tr = document.createElement("tr");
        tr.appendChild(tdCell(el("span", "mono", model.name)));
        tr.appendChild(td(model.runtimeId));
        tr.appendChild(td(model.sizeBytes !== null ? `${Math.round((model.sizeBytes / 1e9) * 10) / 10} ${t("common.unit.gb")}` : "—"));
        tr.appendChild(td(model.modifiedAt ? fmtTime(model.modifiedAt) : "—"));
        const delCell = tdCell(el("button", "btn ghost", t("localModels.delete")));
        const delBtn = delCell.firstChild;
        delBtn.addEventListener("click", async () => {
          delBtn.disabled = true;
          const result = await aios.deleteLocalModel(model.name).catch(() => ({ deleted: false, message: "error" }));
          if (stale(seq)) return;
          if (result.deleted) {
            renderScreen();
          } else {
            showError({ code: "LOCAL_MODELS", message: result.message });
            delBtn.disabled = false;
          }
        });
        tr.appendChild(delCell);
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      installedPanel.appendChild(table);
    }
    root.appendChild(installedPanel);

    /* Pull form + live progress */
    const pullPanel = el("div", "panel");
    pullPanel.style.padding = "14px 16px";
    pullPanel.style.marginTop = "14px";
    const pullHead = el("div", "section-title");
    pullHead.appendChild(icon("plus"));
    pullHead.appendChild(el("span", null, t("localModels.pull")));
    pullPanel.appendChild(pullHead);

    const pullForm = el("div", "form");
    pullForm.style.gap = "8px";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.placeholder = t("localModels.pullPlaceholder");
    nameInput.autocomplete = "off";
    nameInput.setAttribute("aria-label", t("localModels.pullPlaceholder"));
    const dataList = document.createElement("datalist");
    dataList.id = "local-model-suggestions";
    for (const suggestion of LOCAL_MODEL_SUGGESTIONS) {
      const option = document.createElement("option");
      option.value = suggestion;
      dataList.appendChild(option);
    }
    pullForm.appendChild(nameInput);
    pullForm.appendChild(dataList);
    const pullBtn = el("button", "btn primary", t("localModels.pullBtn"));
    pullBtn.type = "button";
    pullForm.appendChild(pullBtn);
    pullPanel.appendChild(pullForm);

    const progressArea = el("div", "form", "");
    progressArea.style.gap = "6px";
    progressArea.style.marginTop = "8px";
    pullPanel.appendChild(progressArea);

    pullBtn.addEventListener("click", async () => {
      const name = nameInput.value.trim();
      if (!name) return;
      pullBtn.disabled = true;
      const started = await aios.pullLocalModel(name).catch(() => null);
      if (stale(seq)) return;
      if (!started) {
        showError({ code: "LOCAL_MODELS", message: "pull_failed" });
        pullBtn.disabled = false;
        return;
      }
      pullBtn.disabled = false;
      progressArea.replaceChildren(el("div", "empty-inline", t("localModels.pullStarted")));
      stopPullTimer();
      pullTimer = setInterval(async () => {
        if (stale(seq)) {
          stopPullTimer();
          return;
        }
        const session = await aios.pullLocalModelProgress(name).catch(() => null);
        if (!session || stale(seq)) return;
        progressArea.replaceChildren();
        const row = el("div", "quota-row");
        const top = el("div", "quota-top");
        top.appendChild(el("span", "mono", session.name));
        const kind = session.status === "done" ? "ok" : session.status === "error" ? "bad" : "warn";
        top.appendChild(badge(kind, t(session.status === "done" ? "localModels.done" : session.status === "error" ? "localModels.error" : "localModels.downloading")));
        row.appendChild(top);
        if (session.status === "error") {
          row.appendChild(el("div", "quota-note", session.error || "error"));
        } else if (typeof session.percent === "number") {
          const track = el("div", "quota-track");
          const fill = el("div", "quota-fill");
          fill.style.width = `${Math.max(0, Math.min(100, session.percent))}%`;
          track.appendChild(fill);
          row.appendChild(track);
        }
        progressArea.appendChild(row);
        if (session.status !== "downloading") stopPullTimer();
      }, 1200);
    });

    root.appendChild(pullPanel);
    view.replaceChildren(root);
  }

  async function loadRecentEvents(seq) {
    const list = el("div", "event-list");
    try {
      const audit = await aios.readAudit({ limit: 15 });
      if (stale(seq)) return list;
      if (!audit.entries || audit.entries.length === 0) {
        list.appendChild(el("div", "empty-inline", t("dash.noRecent")));
        return list;
      }
      for (const entry of audit.entries.slice(0, 8)) {
        const row = el("div", "event-item");
        row.appendChild(el("span", "ev-time", shortTime(entry.timestamp)));
        const body = el("div", "ev-body");
        body.appendChild(el("div", "ev-event", entry.event));
        body.appendChild(el("div", "ev-meta", entry.taskId + (entry.nodeId ? ` · ${entry.nodeId}` : "")));
        row.appendChild(body);
        list.appendChild(row);
      }
    } catch (error) {
      if (!stale(seq)) list.appendChild(el("div", "error-box", `[${error.code || "UNKNOWN"}] ${error.message || String(error)}`));
    }
    return list;
  }

  function shortTime(value) {
    try {
      const d = new Date(value);
      if (Number.isNaN(d.getTime())) return String(value);
      return new Intl.DateTimeFormat(i18n.getLang(), { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(d);
    } catch {
      return String(value);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Tasks                                                              */
  /* ---------------------------------------------------------------- */

  async function renderTasks(seq) {
    const view = $("view-tasks");
    const root = document.createDocumentFragment();

    const toolbar = el("div", "toolbar");
    const newBtn = el("button", "btn primary", "");
    newBtn.appendChild(icon("plus"));
    newBtn.appendChild(document.createTextNode(t("tasks.new")));
    newBtn.addEventListener("click", () => navigate("command"));
    toolbar.appendChild(newBtn);
    const refreshBtn = el("button", "btn", "");
    refreshBtn.appendChild(icon("refresh"));
    refreshBtn.appendChild(document.createTextNode(t("common.refresh")));
    refreshBtn.addEventListener("click", () => renderTasks(++renderSeq));
    toolbar.appendChild(refreshBtn);
    root.appendChild(toolbar);

    const table = el("table", "table");
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    headRow.appendChild(th(t("common.status")));
    headRow.appendChild(th(t("tasks.id")));
    headRow.appendChild(th(t("tasks.objective")));
    headRow.appendChild(th(t("common.updated")));
    head.appendChild(headRow);
    table.appendChild(head);
    const body = document.createElement("tbody");
    body.id = "tasks-body";
    body.appendChild(loadingRow(8));
    table.appendChild(body);
    root.appendChild(table);
    view.replaceChildren(root);

    try {
      const tasks = await aios.listTasks();
      if (stale(seq)) return;
      body.replaceChildren();
      if (tasks.length === 0) {
        body.appendChild(emptyRow(tasks.noTasks, tasks.emptyHint, () => navigate("command"), t("tasks.new")));
        return;
      }
      for (const task of tasks) {
        const tr = document.createElement("tr");
        tr.className = "row-click";
        tr.appendChild(tdCell(statusBadge(task.status)));
        tr.appendChild(tdCell(el("span", "mono", task.taskId)));
        tr.appendChild(td(task.objective || "—"));
        tr.appendChild(td(fmtTime(task.updatedAt)));
        tr.addEventListener("click", () => openInspector(task.taskId));
        body.appendChild(tr);
      }
    } catch (error) {
      if (stale(seq)) return;
      body.replaceChildren();
      const tr = document.createElement("tr");
      tr.appendChild(tdCell(errorBox(error)));
      body.appendChild(tr);
    }
  }

  function emptyRow(title, hint, onAction, actionLabel) {
    const tr = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 4;
    cell.appendChild(stateBox("tasks", title || t("tasks.noTasks"), hint || ""));
    tr.appendChild(cell);
    return tr;
  }

  /* ---------------------------------------------------------------- */
  /* Error classification (honest mapping, never invented values)      */
  /* ---------------------------------------------------------------- */

  const ERROR_KINDS = {
    VALIDATION_FAILED: "bad",
    NOT_FOUND: "warn",
    CORRUPTED: "bad",
    TASK_BUSY: "warn",
    AUTH: "bad",
    RATE_LIMIT: "warn",
    TIMEOUT: "warn",
    NETWORK_ERROR: "warn",
    PROVIDER_ERROR: "warn",
    QUOTA_EXHAUSTED: "warn",
    POLICY_BLOCK: "bad",
    MODEL_UNAVAILABLE: "warn",
    INVALID_REQUEST: "bad",
    MALFORMED: "bad",
    CONTEXT_TOO_LARGE: "bad",
    UNSUPPORTED: "warn",
    INTERNAL: "bad",
    UNKNOWN: "bad",
  };

  function errorKind(error) {
    const code = (error && typeof error.code === "string" && error.code) || "UNKNOWN";
    return {
      code,
      tone: ERROR_KINDS[code] || "bad",
      labelKey: ERROR_KINDS[code] ? `error.${code.toLowerCase()}` : "error.unknown",
    };
  }

  function errorBox(error, options) {
    const kind = errorKind(error);
    const box = el("div", `error-box${kind.tone === "warn" ? " warn-tone" : ""}`);
    box.appendChild(icon("alert"));
    const body = el("div", "err-body");
    const line = el("div", null, "");
    line.appendChild(el("span", "err-chip", kind.code));
    line.appendChild(el("span", "err-label", t(kind.labelKey)));
    body.appendChild(line);
    body.appendChild(el("div", "err-message", (error && error.message) ? String(error.message) : String(error)));
    if (!options || options.retry !== false) {
      const retry = el("button", "btn small", t("empty.retry"));
      retry.type = "button";
      retry.addEventListener("click", () => { renderScreen().catch(() => {}); });
      const wrap = el("div", "err-retry", "");
      wrap.appendChild(retry);
      body.appendChild(wrap);
    }
    box.appendChild(body);
    return box;
  }

  /* ---------------------------------------------------------------- */
  /* Agents (agent registry cards + live strip)                        */
  /* ---------------------------------------------------------------- */

  function miniStat(label, value, tone) {
    const card = el("div", "stat");
    card.appendChild(el("div", "stat-label", label));
    const val = el("div", `stat-value ${tone}`);
    val.textContent = value;
    card.appendChild(val);
    return card;
  }

  function formField(labelKey, control) {
    const field = el("div", "field");
    field.appendChild(el("span", null, t(labelKey)));
    field.appendChild(control);
    return field;
  }

  function namedInput(type, name, placeholderKey, min, max, step) {
    const input = document.createElement("input");
    input.type = type;
    input.name = name;
    if (placeholderKey) input.placeholder = t(placeholderKey);
    if (min !== undefined) input.min = String(min);
    if (max !== undefined) input.max = String(max);
    if (step !== undefined) input.step = String(step);
    return input;
  }

  function collectAgentInput(form) {
    const read = (name) => { const node = form.querySelector(`[name="${name}"]`); return node ? node.value : ""; };
    const readNum = (name, fallback) => { const n = Number(read(name)); return Number.isFinite(n) && n > 0 ? n : fallback; };
    const temperature = Number(read("temperature"));
    const name = read("name").trim();
    const model = read("model").trim();
    if (!name || !model) return null;
    return {
      name,
      role: read("role") || "custom",
      model,
      description: read("description").trim(),
      systemPrompt: read("systemPrompt").trim(),
      temperature: Number.isFinite(temperature) && temperature >= 0 && temperature <= 2 ? temperature : 0.7,
      contextWindow: readNum("contextWindow", 128000),
      maxTokens: readNum("maxTokens", 4096),
      enabled: true,
      skills: read("skills").split(",").map((s) => s.trim()).filter(Boolean),
    };
  }

  function agentRegisterForm(models) {
    const form = el("form", "form agent-form");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const input = collectAgentInput(form);
      if (!input) {
        showError({ code: "VALIDATION_FAILED", message: t("agents.fillRequired") });
        return;
      }
      try {
        await aios.registerAgent(input);
        renderAgents(++renderSeq);
      } catch (error) { showError(error); }
    });

    const nameInput = namedInput("text", "name", "agents.namePlaceholder");
    nameInput.required = true;
    nameInput.maxLength = 120;
    form.appendChild(formField("agents.agentName", nameInput));

    const roleSelect = document.createElement("select");
    roleSelect.name = "role";
    for (const role of ["planner", "researcher", "coder", "tester", "reviewer", "security", "custom"]) {
      const option = document.createElement("option");
      option.value = role;
      option.textContent = t(`agents.role.${role}`);
      roleSelect.appendChild(option);
    }
    const modelInput = namedInput("text", "model", "agents.modelPlaceholder");
    modelInput.required = true;
    modelInput.maxLength = 100;
    const datalist = document.createElement("datalist");
    datalist.id = "agent-model-list";
    for (const model of models || []) {
      const option = document.createElement("option");
      option.value = model.modelId;
      datalist.appendChild(option);
    }
    modelInput.setAttribute("list", "agent-model-list");
    const row1 = el("div", "row");
    row1.appendChild(formField("agents.agentRole", roleSelect));
    row1.appendChild(formField("agents.agentModel", modelInput));
    form.appendChild(row1);
    form.appendChild(datalist);

    const row2 = el("div", "row");
    row2.appendChild(formField("agents.temperature", namedInput("number", "temperature", null, 0, 2, 0.1)));
    row2.appendChild(formField("agents.contextWindow", namedInput("number", "contextWindow", null, 1, 4000000, 1)));
    row2.appendChild(formField("agents.maxTokens", namedInput("number", "maxTokens", null, 1, 1000000, 1)));
    form.appendChild(row2);

    const desc = document.createElement("textarea");
    desc.name = "description";
    desc.rows = 2;
    form.appendChild(formField("agents.agentDescription", desc));
    const prompt = document.createElement("textarea");
    prompt.name = "systemPrompt";
    prompt.rows = 3;
    form.appendChild(formField("agents.agentPrompt", prompt));
    form.appendChild(formField("agents.skills", namedInput("text", "skills", "agents.skillsPlaceholder")));

    const actions = el("div", "toolbar");
    const submit = el("button", "btn primary", "");
    submit.type = "submit";
    submit.appendChild(icon("plus"));
    submit.appendChild(document.createTextNode(t("agents.register")));
    actions.appendChild(submit);
    form.appendChild(actions);
    return form;
  }

  function agentCard(agent, seq) {
    const card = el("div", "agent-card");
    const head = el("div", "agent-card-head");
    const avatar = el("span", "agent-avatar");
    avatar.textContent = (agent.name || "?").slice(0, 1).toUpperCase();
    head.appendChild(avatar);
    const meta = el("div", "agent-card-meta");
    meta.appendChild(el("div", "agent-name", agent.name));
    meta.appendChild(el("div", "agent-sub", `${t(`agents.role.${agent.role}`)} · ${agent.model}`));
    head.appendChild(meta);
    const toggle = el("button", "switch", "");
    toggle.type = "button";
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-checked", agent.enabled ? "true" : "false");
    toggle.appendChild(el("span", "switch-track"));
    toggle.appendChild(el("span", "switch-thumb"));
    toggle.title = agent.enabled ? t("agents.disable") : t("agents.enable");
    toggle.addEventListener("click", async () => {
      try {
        await aios.updateAgent(agent.id, { enabled: !agent.enabled });
        if (!stale(seq)) renderAgents(++renderSeq);
      } catch (error) { showError(error); }
    });
    head.appendChild(toggle);
    card.appendChild(head);
    if (agent.description) card.appendChild(el("div", "agent-desc", agent.description));
    const chips = el("div", "chips");
    for (const skill of (agent.skills || []).slice(0, 4)) chips.appendChild(el("span", "chip", skill));
    if (chips.childNodes.length > 0) card.appendChild(chips);
    const foot = el("div", "agent-card-foot");
    const del = el("button", "btn small ghost", "");
    del.appendChild(icon("close"));
    del.appendChild(document.createTextNode(t("agents.delete")));
    del.addEventListener("click", async () => {
      try {
        await aios.deleteAgent(agent.id);
        if (!stale(seq)) renderAgents(++renderSeq);
      } catch (error) { showError(error); }
    });
    foot.appendChild(del);
    card.appendChild(foot);
    return card;
  }

  async function renderAgents(seq) {
    const view = $("view-agents");
    const root = document.createDocumentFragment();
    root.appendChild(toolbarWithRefresh(seq, () => renderAgents(++renderSeq)));

    const [agentsView, monitor, modelsView] = await Promise.all([
      aios.listAgents(),
      aios.monitorAgents().catch(() => ({ agents: [] })),
      aios.listModels().catch(() => []),
    ]);
    if (stale(seq)) return;

    const workflows = (await aios.listWorkflows().catch(() => ({ workflows: [] }))).workflows || [];
    if (stale(seq)) return;

    const strip = el("div", "stat-strip");
    strip.appendChild(miniStat(t("agents.working"), String((monitor.agents || []).length), "warn"));
    strip.appendChild(miniStat(t("agents.count"), String((agentsView.agents || []).length), "ok"));
    strip.appendChild(miniStat(t("agents.workflows"), String(workflows.length), "unknown"));
    root.appendChild(strip);

    root.appendChild(sectionTitle("agents", t("agents.myAgents")));
    const agents = agentsView.agents || [];
    if (agents.length === 0) {
      root.appendChild(stateBox("agents", t("agents.empty"), t("agents.emptyHint2")));
    } else {
      const grid = el("div", "agent-grid");
      for (const agent of agents) grid.appendChild(agentCard(agent, seq));
      root.appendChild(grid);
    }

    root.appendChild(sectionTitle("plus", t("agents.newAgent")));
    root.appendChild(agentRegisterForm(modelsView));
    view.replaceChildren(root);
  }

  function toolbarWithRefresh(seq, refreshFn) {
    const toolbar = el("div", "toolbar");
    const refreshBtn = el("button", "btn", "");
    refreshBtn.appendChild(icon("refresh"));
    refreshBtn.appendChild(document.createTextNode(t("common.refresh")));
    refreshBtn.addEventListener("click", refreshFn);
    toolbar.appendChild(refreshBtn);
    void seq;
    return toolbar;
  }

  /* ---------------------------------------------------------------- */
  /* Agent Graph (workflow DAGs)                                       */
  /* ---------------------------------------------------------------- */

  let graphWorkflowId = null;

  const GRAPH_NODE_W = 176;
  const GRAPH_NODE_H = 52;
  const GRAPH_GAP_X = 96;
  const GRAPH_GAP_Y = 22;

  async function renderGraph(seq) {
    const view = $("view-graph");
    const root = document.createDocumentFragment();
    const toolbar = toolbarWithRefresh(seq, () => renderGraph(++renderSeq));
    let workflowsView;
    try {
      workflowsView = await aios.listWorkflows();
    } catch (error) {
      root.appendChild(errorBox(error));
      view.replaceChildren(root);
      return;
    }
    if (stale(seq)) return;
    const workflows = workflowsView.workflows || [];
    if (workflows.length === 0) {
      root.appendChild(stateBox("graph", t("graph.empty"), t("graph.emptyHint")));
      view.replaceChildren(root);
      return;
    }
    if (!graphWorkflowId || !workflows.some((workflow) => workflow.workflowId === graphWorkflowId)) {
      graphWorkflowId = workflows[0].workflowId;
    }
    const picker = el("label", "graph-picker");
    picker.appendChild(el("span", null, t("graph.selectHint")));
    const select = document.createElement("select");
    for (const workflow of workflows) {
      const option = document.createElement("option");
      option.value = workflow.workflowId;
      option.textContent = workflow.name;
      select.appendChild(option);
    }
    select.value = graphWorkflowId;
    select.addEventListener("change", () => {
      graphWorkflowId = select.value;
      renderGraph(++renderSeq);
    });
    picker.appendChild(select);
    toolbar.appendChild(picker);
    root.appendChild(toolbar);

    const workflow = workflows.find((candidate) => candidate.workflowId === graphWorkflowId);
    if (!workflow) return;
    root.appendChild(workflowGraphCard(workflow, seq));
    view.replaceChildren(root);
  }

  function workflowGraphCard(workflow, seq) {
    const card = el("div", "graph-card");
    const note = el("div", "graph-note hidden");
    card.appendChild(note);
    const flash = (key) => {
      note.textContent = t(key);
      note.classList.remove("hidden");
      clearTimeout(note._timer);
      note._timer = setTimeout(() => note.classList.add("hidden"), 4000);
    };

    const head = el("div", "graph-card-head");
    const titleWrap = el("div", "graph-title");
    titleWrap.appendChild(el("div", "graph-name", workflow.name));
    if (workflow.description) titleWrap.appendChild(el("div", "graph-sub", workflow.description));
    head.appendChild(titleWrap);
    head.appendChild(badge(F.badgeClass(workflow.status), t(F.workflowStatusKey(workflow.status))));
    const meta = el("div", "graph-meta");
    const steps = workflow.steps || [];
    meta.appendChild(el("span", null, `${steps.length} ${t("graph.steps")}`));
    const depCount = steps.reduce((sum, step) => sum + (step.dependencies || []).length, 0);
    meta.appendChild(el("span", null, `${depCount} ${t("graph.dependencies")}`));
    head.appendChild(meta);
    const actions = el("div", "toolbar");
    if (workflow.status === "pending" || workflow.status === "paused" || workflow.status === "failed") {
      const run = el("button", "btn primary small", "");
      run.appendChild(icon("play"));
      run.appendChild(document.createTextNode(t("graph.execute")));
      run.type = "button";
      run.addEventListener("click", async () => {
        try {
          await aios.executeWorkflow(workflow.workflowId);
          flash("graph.executed");
          if (!stale(seq)) renderGraph(++renderSeq);
        } catch (error) { showError(error); }
      });
      actions.appendChild(run);
    }
    if (workflow.status === "running" || workflow.status === "paused") {
      const cancel = el("button", "btn small ghost", "");
      cancel.appendChild(icon("close"));
      cancel.appendChild(document.createTextNode(t("graph.cancel")));
      cancel.type = "button";
      cancel.addEventListener("click", async () => {
        try {
          await aios.cancelWorkflow(workflow.workflowId);
          flash("graph.cancelled");
          if (!stale(seq)) renderGraph(++renderSeq);
        } catch (error) { showError(error); }
      });
      actions.appendChild(cancel);
    }
    head.appendChild(actions);
    card.appendChild(head);

    if (steps.length === 0) {
      card.appendChild(el("div", "empty-inline", t("graph.noSteps")));
    } else {
      card.appendChild(buildGraphSvg(workflow));
    }

    const open = el("button", "btn small ghost", "");
    open.appendChild(icon("activity"));
    open.appendChild(document.createTextNode(t("tasks.detail.events")));
    open.type = "button";
    open.addEventListener("click", () => openInspector(workflow.workflowId, "events"));
    const foot = el("div", "graph-card-foot");
    foot.appendChild(open);
    card.appendChild(foot);
    return card;
  }

  function graphLayout(steps) {
    const byId = new Map();
    for (const step of steps) byId.set(step.stepId, step);
    const depthOf = new Map();
    const depth = (id) => {
      if (depthOf.has(id)) return depthOf.get(id);
      const step = byId.get(id);
      const deps = step ? (step.dependencies || []).filter((dep) => byId.has(dep)) : [];
      const value = deps.length === 0 ? 0 : 1 + Math.max(...deps.map(depth));
      depthOf.set(id, value);
      return value;
    };
    for (const step of steps) depth(step.stepId);
    const columns = new Map();
    for (const step of steps) {
      const column = depth(step.stepId);
      if (!columns.has(column)) columns.set(column, []);
      columns.get(column).push(step);
    }
    return columns;
  }

  function buildGraphSvg(workflow) {
    const ns = "http://www.w3.org/2000/svg";
    const svgEl = (name, attrs) => {
      const node = document.createElementNS(ns, name);
      for (const key of Object.keys(attrs || {})) node.setAttribute(key, attrs[key]);
      return node;
    };
    const columns = graphLayout(workflow.steps || []);
    const colCount = Math.max(1, ...[...columns.keys()].map((c) => c + 1));
    const rowCount = Math.max(1, ...[...columns.values()].map((c) => c.length));
    const totalW = colCount * GRAPH_NODE_W + (colCount - 1) * GRAPH_GAP_X;
    const totalH = rowCount * GRAPH_NODE_H + (rowCount - 1) * GRAPH_GAP_Y;
    const svg = svgEl("svg", {
      class: "graph-svg",
      viewBox: `0 0 ${totalW} ${totalH}`,
      role: "img",
      "aria-label": workflow.name,
    });

    const pos = new Map();
    for (const [column, steps] of columns) {
      steps.forEach((step, index) => {
        pos.set(step.stepId, {
          x: column * (GRAPH_NODE_W + GRAPH_GAP_X),
          y: index * (GRAPH_NODE_H + GRAPH_GAP_Y),
        });
      });
    }

    const defs = svgEl("defs", {});
    const marker = svgEl("marker", { id: "graph-arrow", markerWidth: 8, markerHeight: 8, refX: 7, refY: 4, orient: "auto" });
    marker.appendChild(svgEl("path", { d: "M0 0 L8 4 L0 8 Z", class: "graph-arrow-head" }));
    defs.appendChild(marker);
    svg.appendChild(defs);

    for (const step of workflow.steps || []) {
      const from = pos.get(step.stepId);
      if (!from) continue;
      for (const depId of step.dependencies || []) {
        const to = pos.get(depId);
        if (!to) continue;
        const x1 = to.x + GRAPH_NODE_W;
        const y1 = to.y + GRAPH_NODE_H / 2;
        const x2 = from.x;
        const y2 = from.y + GRAPH_NODE_H / 2;
        svg.appendChild(svgEl("path", {
          d: `M${x1} ${y1} C${x1 + GRAPH_GAP_X / 2} ${y1}, ${x2 - GRAPH_GAP_X / 2} ${y2}, ${x2} ${y2}`,
          class: "graph-edge",
          fill: "none",
          "marker-end": "url(#graph-arrow)",
        }));
      }
    }

    for (const step of workflow.steps || []) {
      const p = pos.get(step.stepId);
      if (!p) continue;
      const group = svgEl("g", {
        class: `graph-node ${F.badgeClass(step.status)}`,
        transform: `translate(${p.x},${p.y})`,
      });
      group.appendChild(svgEl("rect", { width: GRAPH_NODE_W, height: GRAPH_NODE_H, rx: 10 }));
      const title = svgEl("text", { x: 12, y: 21, class: "graph-node-title" });
      title.textContent = step.title || step.stepId;
      group.appendChild(title);
      const sub = svgEl("text", { x: 12, y: 39, class: "graph-node-sub" });
      sub.textContent = `${step.stepId} · ${step.agentId}`;
      group.appendChild(sub);
      group.addEventListener("click", () => openInspector(workflow.workflowId, "events"));
      svg.appendChild(group);
    }
    return svg;
  }

  /* ---------------------------------------------------------------- */
  /* Command Center                                                     */
  /* ---------------------------------------------------------------- */

  let commandBuilt = false;

  async function renderCommand(seq) {
    const view = $("view-command");
    if (commandBuilt) {
      return;
    }
    commandBuilt = true;
    const root = document.createDocumentFragment();

    const split = el("div", "split");
    const form = el("form", "form");
    form.id = "command-form";

    const objectiveField = el("div", "field");
    objectiveField.appendChild(el("span", null, t("cmd.prompt")));
    const objective = document.createElement("textarea");
    objective.id = "cmd-objective";
    objective.placeholder = t("cmd.promptPlaceholder");
    objective.rows = 3;
    objectiveField.appendChild(objective);
    form.appendChild(objectiveField);

    const criteriaField = el("div", "field");
    criteriaField.appendChild(el("span", null, t("cmd.successCriteria")));
    const criteria = document.createElement("textarea");
    criteria.id = "cmd-criteria";
    criteria.rows = 2;
    criteriaField.appendChild(criteria);
    form.appendChild(criteriaField);

    const constraintsField = el("div", "field");
    constraintsField.appendChild(el("span", null, t("cmd.constraints")));
    const constraints = document.createElement("textarea");
    constraints.id = "cmd-constraints";
    constraints.rows = 2;
    constraintsField.appendChild(constraints);
    form.appendChild(constraintsField);

    const contextField = el("div", "field");
    contextField.appendChild(el("span", null, t("cmd.context")));
    const context = document.createElement("textarea");
    context.id = "cmd-context";
    context.rows = 2;
    contextField.appendChild(context);
    form.appendChild(contextField);

    const outputField = el("div", "field");
    outputField.appendChild(el("span", null, t("cmd.requiredOutput")));
    const output = document.createElement("textarea");
    output.id = "cmd-output";
    output.rows = 2;
    outputField.appendChild(output);
    form.appendChild(outputField);

    const resourcesField = el("div", "field");
    resourcesField.appendChild(el("span", null, t("cmd.resources")));
    const resources = document.createElement("textarea");
    resources.id = "cmd-resources";
    resources.rows = 2;
    resourcesField.appendChild(resources);
    form.appendChild(resourcesField);

    const optionsRow = el("div", "row");
    const qualityField = el("div", "field");
    qualityField.appendChild(el("span", null, t("cmd.quality")));
    const quality = document.createElement("select");
    quality.id = "cmd-quality";
    quality.appendChild(new Option(t("cmd.quality.fastest"), "fastest"));
    quality.appendChild(new Option(t("cmd.quality.balanced"), "balanced"));
    quality.appendChild(new Option(t("cmd.quality.high_quality"), "high_quality"));
    quality.appendChild(new Option(t("cmd.quality.research_grade"), "research_grade"));
    quality.appendChild(new Option(t("cmd.quality.production_grade"), "production_grade"));
    qualityField.appendChild(quality);
    optionsRow.appendChild(qualityField);

    const collabField = el("div", "field");
    collabField.appendChild(el("span", null, t("cmd.collaboration")));
    const collab = document.createElement("select");
    collab.id = "cmd-collab";
    collab.appendChild(new Option(t("cmd.collaboration.autonomous"), "autonomous"));
    collab.appendChild(new Option(t("cmd.collaboration.approvals"), "approvals"));
    collab.appendChild(new Option(t("cmd.collaboration.continuous"), "continuous"));
    collab.appendChild(new Option(t("cmd.collaboration.final_report"), "final_report"));
    collabField.appendChild(collab);
    optionsRow.appendChild(collabField);
    form.appendChild(optionsRow);

    const feedback = el("div", "feedback hidden");
    feedback.id = "cmd-feedback";
    form.appendChild(feedback);

    const resultBox = el("div", "result-box hidden");
    resultBox.id = "cmd-result";
    form.appendChild(resultBox);

    const submit = el("button", "btn primary", t("cmd.execute"));
    submit.id = "cmd-submit";
    submit.type = "submit";
    form.appendChild(submit);

    form.addEventListener("submit", (event) => submitMission(event, submit, feedback, resultBox));
    split.appendChild(form);

    const capsPanel = el("div", "panel");
    capsPanel.style.padding = "14px 16px";
    capsPanel.appendChild(sectionTitle("cpu", t("cmd.capabilitiesTitle")));
    const capsList = el("div", "form", "");
    capsList.style.gap = "6px";
    capsPanel.appendChild(capsList);
    split.appendChild(capsPanel);

    root.appendChild(split);
    view.replaceChildren(root);

    try {
      const caps = await aios.capabilitiesInfo();
      if (stale(seq)) return;
      capsList.replaceChildren();
      const capDefs = [
        ["streaming", t("cmd.cap.streaming")],
        ["structuredOutput", t("cmd.cap.structuredOutput")],
        ["tools", t("cmd.cap.tools")],
        ["approvals", t("cmd.cap.approvals")],
        ["cancellation", t("cmd.cap.cancellation")],
        ["routingOverride", t("cmd.cap.routing")],
      ];
      for (const [key, label] of capDefs) {
        const cap = caps.execution[key];
        if (!cap) continue;
        const row = el("div", "cap-row");
        row.appendChild(el("span", "cap-name", label));
        row.appendChild(badge(cap.supported ? "ok" : "unknown", cap.supported ? t("cmd.supported") : t("cmd.notSupported")));
        row.appendChild(el("span", "cap-integration", cap.integrationPoint || ""));
        capsList.appendChild(row);
      }
    } catch (error) {
      if (!stale(seq)) capsList.appendChild(el("div", "error-box", `[${error.code || "UNKNOWN"}] ${error.message || String(error)}`));
    }
  }

  async function submitMission(event, submit, feedback, resultBox) {
    event.preventDefault();
    clearError();
    const objective = $("cmd-objective").value.trim();
    if (!objective) {
      feedback.textContent = t("cmd.objectiveRequired");
      feedback.classList.remove("hidden");
      return;
    }
    feedback.classList.add("hidden");
    resultBox.classList.add("hidden");
    const params = {
      objective,
      successCriteria: lines($("cmd-criteria").value),
      constraints: lines($("cmd-constraints").value),
      context: $("cmd-context").value.trim() || undefined,
      requiredOutput: $("cmd-output").value.trim() || undefined,
      resources: lines($("cmd-resources").value),
      qualityTarget: $("cmd-quality").value || undefined,
      collaboration: $("cmd-collab").value || undefined,
    };
    submit.disabled = true;
    submit.textContent = t("cmd.executing");
    try {
      const created = await aios.createTask(params);
      if (!created.complete) {
        feedback.textContent = t("cmd.questions") + "\n" + created.questions.map((q) => `- ${q}`).join("\n");
        feedback.classList.remove("hidden");
        submit.disabled = false;
        submit.textContent = t("cmd.execute");
        return;
      }
      const resultBoxInner = el("div", "result-box");
      resultBoxInner.replaceChildren();
      resultBoxInner.appendChild(el("div", "stat-sub", `${t("cmd.taskCreated")} ${created.mission.taskId}`));
      const result = await aios.startTask(params);
      resultBoxInner.replaceChildren();
      const badgeRow = el("div", "event-item");
      badgeRow.appendChild(statusBadge(result.status));
      badgeRow.appendChild(el("span", "ev-event", result.taskId));
      resultBoxInner.appendChild(badgeRow);
      if (result.report) {
        const pre = el("pre", "code");
        pre.textContent = typeof result.report === "string" ? result.report : JSON.stringify(result.report, null, 2).slice(0, 6000);
        resultBoxInner.appendChild(pre);
      }
      viewReplaceResult(resultBox, resultBoxInner);
      navigate("tasks", { task: result.taskId });
    } catch (error) {
      showError(error);
    } finally {
      submit.disabled = false;
      submit.textContent = t("cmd.execute");
    }
  }

  function viewReplaceResult(resultBox, node) {
    resultBox.replaceChildren(node);
    resultBox.classList.remove("hidden");
  }

  function lines(text) {
    return text.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 20);
  }

  /* ---------------------------------------------------------------- */
  /* Providers                                                          */
  /* ---------------------------------------------------------------- */

  async function renderProviders(seq) {
    const view = $("view-providers");
    const root = document.createDocumentFragment();
    root.appendChild(toolbarWithRefresh(seq, () => renderProviders(++renderSeq)));
    const table = el("table", "table");
    const headRow = document.createElement("tr");
    for (const col of [t("providers.name"), t("providers.type"), t("common.status"), t("providers.health"), t("providers.auth"), t("common.configured"), t("providers.policy"), t("providers.models"), t("providers.quota")]) {
      headRow.appendChild(th(col));
    }
    table.appendChild(headRow);
    const body = document.createElement("tbody");
    body.appendChild(loadingRow(8));
    table.appendChild(body);
    root.appendChild(table);
    view.replaceChildren(root);

    try {
      const providers = await aios.listProviders();
      if (stale(seq)) return;
      body.replaceChildren();
      for (const provider of providers) {
        const tr = document.createElement("tr");
        tr.appendChild(tdCell(el("span", null, provider.providerId)));
        tr.appendChild(tdCell(badge(provider.kind === "mock" ? "unknown" : "ok", t(`providers.${provider.kind}`))));
        tr.appendChild(tdCell(badge(provider.enabled ? "ok" : "unknown", provider.enabled ? t("common.enabled") : t("common.disabled"))));
        tr.appendChild(tdCell(badge(F.providerOperationalClass(provider.operational), t(F.providerOperationalKey(provider.operational)))));
        tr.appendChild(td(t(F.authKey(provider.authenticationMethod))));
        tr.appendChild(tdCell(badge(provider.credentialPresent ? "ok" : "unknown", provider.credentialPresent ? t("common.configured") : t("common.notConfigured"))));
        tr.appendChild(tdCell(badge(F.badgeClass(provider.policyStatus.toLowerCase()), t(F.policyKey(provider.policyStatus)))));
        tr.appendChild(td(String(provider.modelCount)));
        tr.appendChild(td(provider.quota ? `${i18n.number(provider.quota.remainingRequests)} ${t("common.unit.req")}` : t("providers.noQuota")));
        body.appendChild(tr);
      }
    } catch (error) {
      if (stale(seq)) return;
      body.replaceChildren();
      const tr = document.createElement("tr");
      tr.appendChild(tdCell(errorBox(error)));
      body.appendChild(tr);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Accounts                                                           */
  /* ---------------------------------------------------------------- */

  async function renderAccounts(seq) {
    const view = $("view-accounts");
    const root = document.createDocumentFragment();
    const note = el("div", "panel", "");
    note.style.padding = "10px 14px";
    note.style.marginBottom = "12px";
    note.appendChild(el("div", "stat-sub", t("accounts.securityNote")));
    root.appendChild(note);

    root.appendChild(toolbarWithRefresh(seq, () => renderAccounts(++renderSeq)));
    const table = el("table", "table");
    const headRow = document.createElement("tr");
    for (const col of [t("common.provider"), t("accounts.identifier"), t("common.status"), t("common.configured"), t("common.account"), t("accounts.registration")]) {
      headRow.appendChild(th(col));
    }
    table.appendChild(headRow);
    const body = document.createElement("tbody");
    body.appendChild(loadingRow(8));
    table.appendChild(body);
    root.appendChild(table);
    view.replaceChildren(root);

    try {
      const result = await aios.listAccounts();
      if (stale(seq)) return;
      const accounts = result.accounts || [];
      body.replaceChildren();
      if (accounts.length === 0) {
        const tr = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 6;
        cell.appendChild(stateBox("key", t("common.none"), t("accounts.envHint")));
        tr.appendChild(cell);
        body.appendChild(tr);
        return;
      }
      for (const account of accounts) {
        const tr = document.createElement("tr");
        tr.appendChild(tdCell(el("span", null, account.providerId)));
        tr.appendChild(tdCell(el("span", "mono", account.accountIdentifier)));
        tr.appendChild(tdCell(badge(account.enabled ? "ok" : "unknown", account.enabled ? t("common.enabled") : t("common.disabled"))));
        tr.appendChild(tdCell(badge(account.credentialPresent ? "ok" : "unknown", account.credentialPresent ? t("common.configured") : t("common.notConfigured"))));
        tr.appendChild(tdCell(el("span", "mono", account.accountResourceId)));
        tr.appendChild(td(account.registeredAt ? fmtTime(account.registeredAt) : "—"));
        body.appendChild(tr);
      }
    } catch (error) {
      if (stale(seq)) return;
      body.replaceChildren();
      const tr = document.createElement("tr");
      tr.appendChild(tdCell(errorBox(error)));
      body.appendChild(tr);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Models                                                             */
  /* ---------------------------------------------------------------- */

  async function renderModels(seq) {
    const view = $("view-models");
    const root = document.createDocumentFragment();

    const toolbar = el("div", "toolbar");
    const refreshBtn = el("button", "btn", "");
    refreshBtn.appendChild(icon("refresh"));
    refreshBtn.appendChild(document.createTextNode(t("common.refresh")));
    refreshBtn.addEventListener("click", () => renderModels(++renderSeq));
    toolbar.appendChild(refreshBtn);
    root.appendChild(toolbar);

    const table = el("table", "table");
    const headRow = document.createElement("tr");
    for (const col of [t("common.model"), t("common.provider"), t("models.context"), t("models.capabilities"), t("models.quality"), t("models.policy")]) {
      headRow.appendChild(th(col));
    }
    table.appendChild(headRow);
    const body = document.createElement("tbody");
    body.appendChild(loadingRow(8));
    table.appendChild(body);
    root.appendChild(table);
    view.replaceChildren(root);

    try {
      const [models, providers] = await Promise.all([aios.listModels(), aios.listProviders()]);
      if (stale(seq)) return;
      const operationalByProvider = {};
      for (const provider of providers) operationalByProvider[provider.providerId] = provider.operational;
      body.replaceChildren();
      if (models.length === 0) {
        const tr = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 6;
        cell.appendChild(stateBox("models", t("common.none"), t("models.subtitle")));
        tr.appendChild(cell);
        body.appendChild(tr);
        return;
      }
      for (const model of models) {
        const tr = document.createElement("tr");
        tr.appendChild(tdCell(el("span", "mono", model.modelId)));
        tr.appendChild(td(providerLabel(model.providerId)));
        tr.appendChild(td(model.contextWindow ? i18n.number(model.contextWindow) : "—"));
        tr.appendChild(tdCell(chips(model.capabilities.map((cap) => t(F.capabilityKey(cap))))));
        tr.appendChild(td(model.qualityScore ? model.qualityScore.toFixed(2) : "—"));
        const policy = model.policyStatus || "UNKNOWN";
        tr.appendChild(tdCell(badge(F.badgeClass(policy.toLowerCase()), t(F.policyKey(policy)))));
        body.appendChild(tr);
      }
    } catch (error) {
      if (stale(seq)) return;
      body.replaceChildren();
      const tr = document.createElement("tr");
      tr.appendChild(tdCell(errorBox(error)));
      body.appendChild(tr);
    }
  }

  function providerLabel(providerId) {
    return providerId && providerId.startsWith("mock-") ? providerId.replace(/^mock-/, "") : providerId || "—";
  }

  function chips(items) {
    const wrap = el("div", "chips");
    for (const item of items) wrap.appendChild(el("span", "chip", item));
    return wrap;
  }

  /* ---------------------------------------------------------------- */
  /* Quota                                                              */
  /* ---------------------------------------------------------------- */

  async function renderQuota(seq) {
    const view = $("view-quota");
    const root = document.createDocumentFragment();
    root.appendChild(toolbarWithRefresh(seq, () => renderQuota(++renderSeq)));
    const table = el("table", "table");
    const headRow = document.createElement("tr");
    for (const col of [t("quota.provider"), t("quota.source"), t("quota.requests"), t("quota.tokens")]) {
      headRow.appendChild(th(col));
    }
    table.appendChild(headRow);
    const body = document.createElement("tbody");
    body.appendChild(loadingRow(8));
    table.appendChild(body);
    root.appendChild(table);
    view.replaceChildren(root);

    try {
      const quota = await aios.listQuota();
      if (stale(seq)) return;
      body.replaceChildren();
      if (quota.length === 0) {
        const tr = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 4;
        cell.appendChild(stateBox("quota", t("quota.noData"), t("quota.subtitle")));
        tr.appendChild(cell);
        body.appendChild(tr);
        return;
      }
      for (const q of quota) {
        const tr = document.createElement("tr");
        tr.appendChild(tdCell(el("span", null, q.providerId)));
        tr.appendChild(td(q.known ? t(F.quotaSourceKey(q.source)) : t("quota.unknown")));
        tr.appendChild(td(q.known && q.remainingRequests !== null ? i18n.number(q.remainingRequests) : t("quota.unknown")));
        tr.appendChild(td(q.known && q.remainingTokens !== null ? i18n.number(q.remainingTokens) : t("quota.unknown")));
        body.appendChild(tr);
      }
    } catch (error) {
      if (stale(seq)) return;
      body.replaceChildren();
      const tr = document.createElement("tr");
      tr.appendChild(tdCell(errorBox(error)));
      body.appendChild(tr);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Live Monitor                                                       */
  /* ---------------------------------------------------------------- */

  async function renderMonitor(seq) {
    const view = $("view-monitor");
    const root = document.createDocumentFragment();
    root.appendChild(toolbarWithRefresh(seq, () => renderMonitor(++renderSeq)));

    const strip = el("div", "stat-strip");
    const stats = [
      { label: t("monitor.active"), key: "active" },
      { label: t("monitor.retries"), key: "retries" },
      { label: t("monitor.fallbacks"), key: "fallbacks" },
      { label: t("monitor.recovery"), key: "recovery" },
      { label: t("monitor.failures"), key: "failures" },
    ];
    for (const stat of stats) {
      const card = el("div", "stat");
      card.appendChild(el("div", "stat-label", stat.label));
      const value = el("div", "stat-value");
      value.dataset.key = stat.key;
      value.textContent = "…";
      card.appendChild(value);
      strip.appendChild(card);
    }
    root.appendChild(strip);

    const split = el("div", "split");
    split.style.marginTop = "16px";

    const agentsPanel = el("div", "panel");
    agentsPanel.style.padding = "14px 16px";
    agentsPanel.appendChild(sectionTitle("agents", t("agents.title")));
    const agentsList = el("div", "event-list");
    agentsPanel.appendChild(agentsList);
    split.appendChild(agentsPanel);

    const eventsPanel = el("div", "panel");
    eventsPanel.style.padding = "14px 16px";
    eventsPanel.appendChild(sectionTitle("activity", t("monitor.recent")));
    const eventsList = el("div", "event-list");
    eventsPanel.appendChild(eventsList);
    split.appendChild(eventsPanel);

    root.appendChild(split);
    view.replaceChildren(root);

    try {
      const [monitor, audit, failures] = await Promise.all([
        aios.monitorAgents(),
        aios.readAudit({ limit: 30 }),
        aios.listFailures().catch(() => ({ records: [], integrity: "UNAVAILABLE" })),
      ]);
      if (stale(seq)) return;

      const byKey = { active: String((monitor.agents || []).length) };
      let retries = 0;
      let fallbacks = 0;
      let recovery = 0;
      for (const agent of monitor.agents || []) {
        const traces = await aios.readTraces(agent.taskId, 50).catch(() => null);
        if (stale(seq)) return;
        if (traces) {
          for (const trace of traces.traces) {
            retries += trace.retries || 0;
            if (trace.fallbackUsed) fallbacks += 1;
            if (trace.recoveryAttempts) recovery += trace.recoveryAttempts;
          }
        }
      }
      byKey.retries = String(retries);
      byKey.fallbacks = String(fallbacks);
      byKey.recovery = String(recovery);
      byKey.failures = String((failures.records || []).length);
      for (const card of strip.querySelectorAll(".stat-value")) {
        card.textContent = byKey[card.dataset.key] || "0";
      }

      const agents = monitor.agents || [];
      agentsList.replaceChildren();
      if (agents.length === 0) {
        agentsList.appendChild(el("div", "empty-inline", t("monitor.noActive")));
      } else {
        for (const agent of agents) {
          const row = el("div", "event-item");
          row.appendChild(statusBadge(agent.taskStatus));
          const body = el("div", "ev-body");
          body.appendChild(el("div", "ev-event", agent.stage || agent.nodeId));
          body.appendChild(el("div", "ev-meta", `${agent.taskId} · ${agent.providerId || t("common.none")} · ${agent.modelId || ""}`));
          row.appendChild(body);
          row.style.cursor = "pointer";
          row.addEventListener("click", () => openInspector(agent.taskId));
          agentsList.appendChild(row);
        }
      }

      const entries = (audit.entries || []).slice(0, 12);
      eventsList.replaceChildren();
      if (entries.length === 0) {
        eventsList.appendChild(el("div", "empty-inline", t("monitor.noEvents")));
      } else {
        for (const entry of entries) {
          const row = el("div", "event-item");
          row.appendChild(el("span", "ev-time", shortTime(entry.timestamp)));
          const body = el("div", "ev-body");
          body.appendChild(el("div", "ev-event", entry.event));
          body.appendChild(el("div", "ev-meta", `${entry.taskId}${entry.nodeId ? ` · ${entry.nodeId}` : ""}`));
          row.appendChild(body);
          eventsList.appendChild(row);
        }
      }
    } catch (error) {
      if (stale(seq)) return;
      view.replaceChildren(errorBox(error));
    }
  }

  /* ---------------------------------------------------------------- */
  /* Audit                                                              */
  /* ---------------------------------------------------------------- */

  async function renderAudit(seq) {
    const view = $("view-audit");
    const root = document.createDocumentFragment();

    const toolbar = el("div", "toolbar");
    const taskFilter = document.createElement("input");
    taskFilter.type = "text";
    taskFilter.id = "audit-task";
    taskFilter.placeholder = t("audit.taskFilter");
    taskFilter.style.minWidth = "220px";
    toolbar.appendChild(taskFilter);
    const limitSelect = document.createElement("select");
    limitSelect.id = "audit-limit";
    for (const value of [25, 50, 100, 200]) {
      limitSelect.appendChild(new Option(`${value} ${t("audit.limit")}`, String(value)));
    }
    limitSelect.value = "100";
    toolbar.appendChild(limitSelect);
    const applyBtn = el("button", "btn", t("common.apply"));
    applyBtn.addEventListener("click", () => renderAudit(++renderSeq));
    toolbar.appendChild(applyBtn);
    const refreshBtn = el("button", "btn", "");
    refreshBtn.appendChild(icon("refresh"));
    refreshBtn.appendChild(document.createTextNode(t("common.refresh")));
    refreshBtn.addEventListener("click", () => renderAudit(++renderSeq));
    toolbar.appendChild(refreshBtn);
    root.appendChild(toolbar);

    const integrity = el("div", "event-item");
    integrity.style.border = "none";
    integrity.appendChild(badge("unknown", t("empty.loading")));
    root.appendChild(integrity);

    const table = el("table", "table");
    const headRow = document.createElement("tr");
    for (const col of [t("audit.timestamp"), t("audit.event"), t("audit.task"), t("audit.node"), t("audit.level")]) {
      headRow.appendChild(th(col));
    }
    table.appendChild(headRow);
    const body = document.createElement("tbody");
    body.appendChild(loadingRow(8));
    table.appendChild(body);
    root.appendChild(table);
    view.replaceChildren(root);

    try {
      const taskId = taskFilter.value.trim() || null;
      const limit = parseInt(limitSelect.value, 10) || 100;
      const audit = await aios.readAudit(taskId ? { taskId, limit } : { limit });
      if (stale(seq)) return;
      integrity.replaceChildren(integrityBadge(audit.integrity));
      body.replaceChildren();
      const entries = audit.entries || [];
      if (entries.length === 0) {
        const tr = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 5;
        cell.textContent = t("audit.noEntries");
        tr.appendChild(cell);
        body.appendChild(tr);
        return;
      }
      for (const entry of entries) {
        const tr = document.createElement("tr");
        tr.appendChild(td(fmtTime(entry.timestamp)));
        tr.appendChild(tdCell(el("span", null, entry.event)));
        tr.appendChild(tdCell(el("span", "mono", entry.taskId)));
        tr.appendChild(td(entry.nodeId || "—"));
        tr.appendChild(td(entry.level));
        body.appendChild(tr);
      }
    } catch (error) {
      if (stale(seq)) return;
      body.replaceChildren();
      const tr = document.createElement("tr");
      tr.appendChild(tdCell(errorBox(error)));
      body.appendChild(tr);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Memory                                                             */
  /* ---------------------------------------------------------------- */

  async function renderMemory(seq) {
    const view = $("view-memory");
    const root = document.createDocumentFragment();

    const toolbar = el("div", "toolbar");
    const taskInput = document.createElement("input");
    taskInput.type = "text";
    taskInput.id = "memory-task";
    taskInput.placeholder = t("tasks.id");
    taskInput.style.minWidth = "220px";
    toolbar.appendChild(taskInput);
    const loadBtn = el("button", "btn", t("common.apply"));
    loadBtn.addEventListener("click", () => renderMemory(++renderSeq));
    toolbar.appendChild(loadBtn);
    root.appendChild(toolbar);

    const integrity = el("div", "event-item");
    integrity.style.border = "none";
    integrity.appendChild(badge("unknown", t("empty.loading")));
    root.appendChild(integrity);

    const digestLine = el("div", "stat-sub");
    digestLine.id = "memory-digest";
    root.appendChild(digestLine);

    const list = el("div", "memory-list");
    list.id = "memory-body";
    root.appendChild(list);
    view.replaceChildren(root);

    const taskId = taskInput.value.trim();
    if (!taskId) {
      list.replaceChildren(el("div", "empty-inline", t("memory.enterTask")));
      integrity.replaceChildren();
      digestLine.textContent = "";
      return;
    }
    try {
      const memory = await aios.readMemory(taskId);
      if (stale(seq)) return;
      const kind = memory.integrity === "VALID" ? "ok" : memory.integrity === "INVALID" ? "bad" : "unknown";
      integrity.replaceChildren(badge(kind, t(`memory.integrity.${memory.integrity.toLowerCase()}`)));
      digestLine.textContent = memory.digest ? `${t("common.digest")}: ${memory.digest}` : "";
      list.replaceChildren();
      const entries = memory.entries || [];
      if (entries.length === 0) {
        list.appendChild(el("div", "empty-inline", t("memory.noEntries")));
        return;
      }
      const count = el("div", "stat-sub", `${entries.length} ${t("memory.entryCount")}`);
      list.appendChild(count);
      for (const entry of entries) {
        const card = el("div", "memory-item");
        card.appendChild(el("div", "mem-meta", `${entry.nodeId} · ${fmtTime(entry.recordedAt)}`));
        card.appendChild(el("div", "mem-content", entry.content));
        list.appendChild(card);
      }
    } catch (error) {
      if (stale(seq)) return;
      integrity.replaceChildren();
      list.replaceChildren(errorBox(error));
    }
  }

  /* ---------------------------------------------------------------- */
  /* Failures                                                           */
  /* ---------------------------------------------------------------- */

  async function renderFailures(seq) {
    const view = $("view-failures");
    const root = document.createDocumentFragment();
    root.appendChild(toolbarWithRefresh(seq, () => renderFailures(++renderSeq)));
    const table = el("table", "table");
    const headRow = document.createElement("tr");
    for (const col of [t("failures.recordedAt"), t("common.task"), t("common.node"), t("failures.stage"), t("failures.code"), t("failures.route"), t("failures.attempt"), t("common.status")]) {
      headRow.appendChild(th(col));
    }
    table.appendChild(headRow);
    const body = document.createElement("tbody");
    body.appendChild(loadingRow(8));
    table.appendChild(body);
    root.appendChild(table);
    view.replaceChildren(root);

    try {
      const failures = await aios.listFailures();
      if (stale(seq)) return;
      body.replaceChildren();
      const records = failures.records || [];
      if (records.length === 0) {
        const tr = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 8;
        cell.appendChild(stateBox("failures", t("failures.noFailures"), t("failures.emptyHint")));
        tr.appendChild(cell);
        body.appendChild(tr);
        return;
      }
      for (const record of records) {
        const tr = document.createElement("tr");
        tr.appendChild(td(fmtTime(record.timestamp)));
        tr.appendChild(tdCell(el("span", "mono", record.taskId)));
        tr.appendChild(tdCell(el("span", "mono", record.nodeId)));
        tr.appendChild(td(record.phase));
        tr.appendChild(tdCell(el("span", "mono", record.code)));
        tr.appendChild(td(record.route || "—"));
        tr.appendChild(td(String(record.attempt)));
        tr.appendChild(tdCell(badge("bad", t("failures.retry"))));
        body.appendChild(tr);
      }
    } catch (error) {
      if (stale(seq)) return;
      body.replaceChildren();
      const tr = document.createElement("tr");
      tr.appendChild(tdCell(errorBox(error)));
      body.appendChild(tr);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Doctor                                                             */
  /* ---------------------------------------------------------------- */

  let doctorLoaded = false;

  async function renderDoctor(seq) {
    const view = $("view-doctor");
    if (doctorLoaded) return;
    doctorLoaded = true;

    const root = document.createDocumentFragment();
    const toolbar = el("div", "toolbar");
    const runBtn = el("button", "btn primary", "");
    runBtn.appendChild(icon("doctor"));
    runBtn.appendChild(document.createTextNode(t("doctor.run")));
    const strict = document.createElement("input");
    strict.type = "checkbox";
    strict.id = "doctor-strict";
    const strictLabel = el("label", null, t("doctor.strict"));
    strictLabel.prepend(strict);
    toolbar.appendChild(runBtn);
    toolbar.appendChild(strictLabel);
    root.appendChild(toolbar);

    const checksPanel = el("div", "doctor-group");
    checksPanel.appendChild(el("div", "empty-inline", t("doctor.noData")));
    root.appendChild(checksPanel);
    view.replaceChildren(root);

    const run = async () => {
      checksPanel.replaceChildren(loadingInline());
      runBtn.disabled = true;
      try {
        const checks = await aios.runDoctor(strict.checked);
        if (stale(seq)) return;
        checksPanel.replaceChildren();
        renderDoctorChecks(checksPanel, checks);
      } catch (error) {
        if (stale(seq)) return;
        checksPanel.replaceChildren(errorBox(error, { retry: false }));
      } finally {
        runBtn.disabled = false;
      }
    };
    runBtn.addEventListener("click", run);
    run();
  }

  function renderDoctorChecks(panel, checks) {
    const grouped = {};
    for (const check of checks) {
      const group = (check.name || "").split(":")[0] || t("doctor.general");
      (grouped[group] = grouped[group] || []).push(check);
    }
    const order = ["CORE", "SECURITY", "PROVIDERS", "STORAGE", "AUDIT", "MEMORY", "DESKTOP"];
    const groups = Object.keys(grouped).sort((a, b) => {
      const ia = order.indexOf(a.toUpperCase());
      const ib = order.indexOf(b.toUpperCase());
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    for (const group of groups) {
      const wrapper = el("div", "doctor-group");
      const h4 = el("h4", null, t(`doctor.group.${group.toLowerCase()}`) || group);
      wrapper.appendChild(h4);
      for (const check of grouped[group]) {
        const row = el("div", "doctor-check");
        const kind = check.result === "PASS" || check.ok ? "ok" : check.result === "FAIL" ? "bad" : check.result === "WARN" ? "warn" : "unknown";
        row.appendChild(badge(kind, t(`doctor.${check.result.toLowerCase()}`)));
        row.appendChild(el("span", "dc-name", check.name));
        row.appendChild(el("span", "dc-msg", check.message || ""));
        wrapper.appendChild(row);
      }
      panel.appendChild(wrapper);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Settings                                                           */
  /* ---------------------------------------------------------------- */

  function renderSettings(seq) {
    const view = $("view-settings");
    const root = document.createDocumentFragment();

    const general = el("div", "settings-section");
    general.appendChild(el("h4", null, t("settings.general")));
    general.appendChild(settingsRow(t("settings.language"), langSelect()));
    general.appendChild(settingsRow(t("settings.theme"), themeSelect()));
    const modeRow = el("label", "switch switch-labeled");
    const modeInput = document.createElement("input");
    modeInput.type = "checkbox";
    modeInput.className = "switch-input";
    modeInput.checked = mode === "developer";
    modeInput.setAttribute("role", "switch");
    modeInput.setAttribute("aria-label", t("settings.mode"));
    modeInput.addEventListener("change", () => setMode(modeInput.checked ? "developer" : "normal"));
    const modeTrack = el("span", "switch-track");
    modeTrack.appendChild(el("span", "switch-thumb"));
    modeRow.appendChild(modeInput);
    modeRow.appendChild(modeTrack);
    general.appendChild(settingsRow(t("settings.mode"), modeRow));
    const refreshRow = settingsRow(t("settings.refresh"), "");
    const refreshInput = document.createElement("input");
    refreshInput.type = "number";
    refreshInput.min = "2";
    refreshInput.max = "120";
    refreshInput.step = "1";
    refreshInput.value = String(refreshSeconds);
    refreshInput.style.width = "90px";
    const saveBtn = el("button", "btn primary", t("common.save"));
    const savedHint = el("span", "stat-sub", "");
    const rowValue = el("div", "sr-value");
    rowValue.style.display = "flex";
    rowValue.style.gap = "8px";
    rowValue.style.alignItems = "center";
    rowValue.appendChild(refreshInput);
    rowValue.appendChild(saveBtn);
    rowValue.appendChild(savedHint);
    refreshRow.replaceChildren(refreshRow.querySelector(".sr-label"), rowValue);
    general.appendChild(refreshRow);
    root.appendChild(general);

    const ai = el("div", "settings-section");
    ai.appendChild(el("h4", null, t("settings.ai")));
    ai.appendChild(settingsRow(t("settings.routing"), el("span", "sr-label", "—")));
    ai.appendChild(settingsRow(t("settings.execution"), el("span", "sr-label", "—")));
    const providersBtn = el("button", "btn small", t("setup.reopen"));
    providersBtn.type = "button";
    providersBtn.addEventListener("click", () => {
      aios.setupStatus()
        .then((status) => openSetupOverlay(status))
        .catch(() => {});
    });
    ai.appendChild(settingsRow(t("settings.providers"), providersBtn));
    root.appendChild(ai);

    const security = el("div", "settings-section");
    security.appendChild(el("h4", null, t("settings.security")));
    security.appendChild(settingsRow(t("settings.credentialStatus"), el("span", "sr-label", t("common.configured"))));
    security.appendChild(settingsRow(t("settings.storage"), el("span", "sr-label", t("common.connected"))));
    security.appendChild(settingsRow(t("settings.redaction"), el("span", "sr-label", t("common.enabled"))));
    root.appendChild(security);

    const advanced = el("div", "settings-section");
    advanced.appendChild(el("h4", null, t("settings.advanced")));
    const workspaceRow = settingsRow(t("settings.workspace"), el("span", "sr-value mono", "…"));
    advanced.appendChild(workspaceRow);
    root.appendChild(advanced);

    const about = el("div", "settings-section");
    about.appendChild(el("h4", null, t("settings.about")));
    const aboutRows = el("div", "kv");
    aboutRows.appendChild(kvRow(t("settings.version"), "…"));
    aboutRows.appendChild(kvRow(t("settings.electron"), "…"));
    aboutRows.appendChild(kvRow(t("settings.node"), "…"));
    aboutRows.appendChild(kvRow(t("settings.phase"), "…"));
    aboutRows.appendChild(kvRow(t("settings.startedAt"), "…"));
    about.appendChild(aboutRows);
    root.appendChild(about);

    const limitations = el("div", "settings-section");
    limitations.appendChild(el("h4", null, t("settings.limitations")));
    const list = el("ul", "limits");
    list.appendChild(el("li", null, t("settings.limitation.cancellation")));
    list.appendChild(el("li", null, t("settings.limitation.live")));
    list.appendChild(el("li", null, t("settings.limitation.secrets")));
    limitations.appendChild(list);
    root.appendChild(limitations);

    view.replaceChildren(root);

    saveBtn.addEventListener("click", () => {
      const value = parseInt(refreshInput.value, 10);
      if (Number.isFinite(value) && value >= 2 && value <= 120) {
        refreshSeconds = value;
        persistRefresh();
        savedHint.textContent = t("settings.saved");
        restartPolling();
      }
    });

    aios.appInfo().then((info) => {
      if (stale(seq)) return;
      const ws = workspaceRow.querySelector(".sr-value");
      if (ws) ws.textContent = info.workspaceRoot;
      const values = aboutRows.querySelectorAll(".kv-row .v");
      const rows = [info.version, info.electron || "—", info.node || "—", info.phase, fmtTime(info.startedAt)];
      values.forEach((node, index) => {
        if (node && rows[index] !== undefined) node.textContent = String(rows[index]);
      });
    }).catch((error) => {
      if (!stale(seq)) view.appendChild(errorBox(error));
    });
  }

  function settingsRow(label, valueNode) {
    const row = el("div", "settings-row");
    row.appendChild(el("span", "sr-label", label));
    if (typeof valueNode === "string") row.appendChild(el("span", "sr-value", valueNode));
    else row.appendChild(valueNode);
    return row;
  }

  function kvRow(label, value) {
    const row = el("div", "kv-row");
    row.appendChild(el("span", "k", label));
    row.appendChild(el("span", "v", value));
    return row;
  }

  function langSelect() {
    const select = document.createElement("select");
    for (const code of window.AIOSI18N.LOCALES) {
      select.appendChild(new Option(t("lang.name"), code));
    }
    select.value = i18n.getLang();
    select.addEventListener("change", () => setLanguage(select.value));
    return select;
  }

  function themeSelect() {
    const select = document.createElement("select");
    select.appendChild(new Option(t("settings.theme.dark"), "dark"));
    select.appendChild(new Option(t("settings.theme.light"), "light"));
    select.value = theme;
    select.addEventListener("change", () => setTheme(select.value));
    return select;
  }

  function setLanguage(next) {
    if (!window.AIOSI18N.isSupported(next)) return;
    lang = next;
    localStorage.setItem(STORAGE_LANG, next);
    i18n.setLang(next);
    document.documentElement.lang = next;
    document.documentElement.dir = i18n.dir();
    $("tb-lang-wrap").title = t("topbar.language");
    const paletteBtn = $("tb-palette");
    if (paletteBtn) paletteBtn.title = t("palette.title");
    buildNav();
    syncNavActive();
    setPageTitle();
    updateModeButton();
    renderScreen();
  }

  function setTheme(next) {
    theme = next;
    localStorage.setItem(STORAGE_THEME, next);
    applyTheme();
  }

  /* ---------------------------------------------------------------- */
  /* Task inspector (context panel)                                     */
  /* ---------------------------------------------------------------- */

  let inspectorTaskId = null;
  let inspectorTab = "overview";

  function openInspector(taskId, initialTab) {
    inspectorTaskId = taskId;
    inspectorTab = initialTab || "overview";
    $("inspector").classList.remove("hidden");
    $("inspector-backdrop").classList.remove("hidden");
    renderInspector();
  }

  function closeInspector() {
    inspectorTaskId = null;
    $("inspector").classList.add("hidden");
    $("inspector-backdrop").classList.add("hidden");
    if (currentParams.task) {
      currentParams.task = undefined;
      history.replaceState(null, "", R.urlFor(currentScreen, {}));
    }
  }

  async function renderInspector() {
    const content = $("inspector-content");
    if (!inspectorTaskId) return;
    content.replaceChildren(loadingInline());
    let detail;
    try {
      detail = await aios.getTask(inspectorTaskId);
    } catch (error) {
      content.replaceChildren(errorBox(error));
      return;
    }

    const root = document.createDocumentFragment();
    const head = el("div", "inspector-head");
    const closeBtn = el("button", "tb-button", "");
    closeBtn.innerHTML = ICONS.close || "";
    closeBtn.addEventListener("click", closeInspector);
    head.appendChild(closeBtn);
    head.appendChild(el("h3", null, inspectorTaskId));
    root.appendChild(head);

    const body = el("div", "inspector-body");
    const tabs = el("div", "inspector-tabs");
    const tabDefs = [
      ["overview", t("tasks.detail.overview")],
      ["events", t("tasks.detail.events")],
      ["timeline", t("tasks.detail.timeline")],
      ["output", t("tasks.detail.output")],
      ["tools", t("tasks.detail.tools")],
      ["retries", t("tasks.detail.retries")],
      ["fallback", t("tasks.detail.fallback")],
      ["recovery", t("tasks.detail.recovery")],
      ["audit", t("tasks.detail.audit")],
      ["memory", t("tasks.detail.memory")],
    ];
    for (const [id, label] of tabDefs) {
      const tabBtn = el("button", inspectorTab === id ? "active" : "", label);
      tabBtn.dataset.tab = id;
      tabBtn.addEventListener("click", () => {
        inspectorTab = id;
        renderInspector();
      });
      tabs.appendChild(tabBtn);
    }
    body.appendChild(tabs);

    const tabBody = el("div", "inspector-tab");
    tabBody.id = "inspector-tab-body";
    body.appendChild(tabBody);
    root.appendChild(body);
    content.replaceChildren(root);
    renderInspectorTab(tabBody, detail);
  }

  async function renderInspectorTab(tabBody, detail) {
    tabBody.replaceChildren(loadingInline());
    const seq = ++renderSeq;
    switch (inspectorTab) {
      case "overview": return renderInspectorOverview(tabBody, detail, seq);
      case "events": return renderInspectorEvents(tabBody, seq);
      case "timeline": return renderInspectorTimeline(tabBody, seq);
      case "output": return renderInspectorOutput(tabBody, detail);
      case "tools": return renderInspectorTools(tabBody, seq);
      case "retries": return renderInspectorRetries(tabBody, seq);
      case "fallback": return renderInspectorFallback(tabBody, seq);
      case "recovery": return renderInspectorRecovery(tabBody, seq);
      case "audit": return renderInspectorAudit(tabBody, seq);
      case "memory": return renderInspectorMemory(tabBody, seq);
      default: return Promise.resolve();
    }
  }

  async function readTraces() {
    return aios.readTraces(inspectorTaskId, 200).catch(() => null);
  }

  async function renderInspectorOverview(tabBody, detail, seq) {
    const root = document.createDocumentFragment();
    if (!detail.exists) {
      root.appendChild(stateBox("info", t("common.unknown"), t("tasks.detail.noTimeline")));
      tabBody.replaceChildren(root);
      return;
    }
    if (detail.corrupted) {
      root.appendChild(errorBox({ code: "CORRUPTED", message: t("status.corrupted") }));
    }

const grid = el("div", "detail-grid");
    grid.appendChild(dgItem(t("common.status"), statusBadge(detail.derived.status)));
    grid.appendChild(dgItem(t("common.updated"), fmtTime(detail.state && detail.state.updatedAt)));
    const currentNode = detail.state && detail.state.currentNodeId;
    grid.appendChild(dgItem(t("common.node"), el("span", "mono", currentNode || t("common.none"))));
    grid.appendChild(dgItem(t("common.duration"), null));
    const routeHistory = detail.state && detail.state.routeHistory;
    const lastRoute = routeHistory && routeHistory.length > 0 ? routeHistory[routeHistory.length - 1] : null;
    if (lastRoute) grid.appendChild(dgItem(t("tasks.detail.route"), el("span", "mono", `${lastRoute.modelId}@${lastRoute.providerId}`)));
    root.appendChild(grid);

    const plan = detail.plan;
    if (plan && Array.isArray(plan.nodes) && plan.nodes.length > 0) {
      root.appendChild(sectionTitle("layers", t("tasks.detail.plan")));
      const planList = el("div", "event-list");
      for (const node of plan.nodes) {
        const row = el("div", "event-item");
        const kind = F.badgeClass(node.status);
        row.appendChild(badge(kind, t(F.nodeStatusKey(node.status))));
        const body = el("div", "ev-body");
        body.appendChild(el("div", "ev-event", node.title || node.nodeId));
        const meta = [node.nodeId, node.kind, node.route ? `${node.route.modelId}@${node.route.providerId}` : ""].filter(Boolean).join(" · ");
        body.appendChild(el("div", "ev-meta", meta));
        row.appendChild(body);
        planList.appendChild(row);
      }
      root.appendChild(planList);
    }

    if (detail.traceTail.length > 0) {
      root.appendChild(sectionTitle("activity", t("tasks.detail.trace")));
      const pre = el("pre", "code");
      pre.textContent = detail.traceTail.join("\n");
      root.appendChild(pre);
    }

    if (!stale(seq)) tabBody.replaceChildren(root);
  }

  async function renderInspectorTimeline(tabBody, seq) {
    const traces = await readTraces();
    if (!stale(seq)) tabBody.replaceChildren(traceTimeline(traces, seq));
  }

  async function renderInspectorEvents(tabBody, seq) {
    let eventsView;
    try {
      eventsView = await aios.taskEvents(inspectorTaskId);
    } catch (error) {
      if (!stale(seq)) tabBody.replaceChildren(errorBox(error));
      return;
    }
    const root = document.createDocumentFragment();
    const events = (eventsView && eventsView.events) || [];
    if (events.length === 0) {
      root.appendChild(el("div", "empty-inline", t("tasks.detail.noTimeline")));
    } else {
      const list = el("div", "event-list");
      for (const event of events.slice().reverse()) {
        const row = el("div", "event-item");
        const kind = event.type === "completed" || event.type === "started" ? "ok" : event.type === "failed" ? "bad" : "warn";
        row.appendChild(badge(kind, t(`graph.event.${event.type}`)));
        const body = el("div", "ev-body");
        body.appendChild(el("div", "ev-event", event.message || ""));
        body.appendChild(el("div", "ev-meta", `${shortTime(event.createdAt)} · ${event.eventId}`));
        row.appendChild(body);
        list.appendChild(row);
      }
      root.appendChild(list);
    }
    if (!stale(seq)) tabBody.replaceChildren(root);
  }

  function traceTimeline(traces, seq) {
    const root = document.createDocumentFragment();
    if (!traces || traces.traces.length === 0) {
      root.appendChild(el("div", "empty-inline", t("tasks.detail.noTimeline")));
      return root;
    }
    const list = el("div", "event-list");
    for (const trace of traces.traces.slice().reverse()) {
      const row = el("div", "event-item");
      const kind = trace.result === "success" ? "ok" : trace.result === "blocked" ? "warn" : "bad";
      row.appendChild(badge(kind, t(`tasks.detail.${trace.result}`)));
      const body = el("div", "ev-body");
      body.appendChild(el("div", "ev-event", `${trace.nodeId} · ${trace.agent}`));
      const meta = [
        trace.model ? `${trace.model}@${trace.providerId}` : trace.providerId,
        t("common.time") + ": " + shortTime(trace.timestamp),
      ].filter(Boolean).join(" · ");
      body.appendChild(el("div", "ev-meta", meta));
      row.appendChild(body);
      list.appendChild(row);
    }
    root.appendChild(list);
    if (seq === undefined) void seq;
    return root;
  }

  async function renderInspectorOutput(tabBody, detail) {
    const root = document.createDocumentFragment();
    const state = detail.state || {};
    root.appendChild(sectionTitle("file", t("tasks.detail.output")));
    const objective = await taskObjectiveText();
    if (objective) {
      root.appendChild(settingsRow(t("tasks.objective"), el("span", "sr-value", objective)));
    }
    if (state.inFlight) {
      root.appendChild(settingsRow(t("tasks.detail.inFlight"), el("span", "sr-value", `${state.inFlight.nodeId} · ${t("agents.attempt")} ${state.inFlight.attempt}`)));
    }
    root.appendChild(el("div", "empty-inline", t("tasks.detail.noOutput")));
    root.appendChild(el("div", "stat-sub", t("tasks.detail.outputHint")));
    tabBody.replaceChildren(root);
  }

  async function taskObjectiveText() {
    try {
      const tasks = await aios.listTasks();
      const found = tasks.find((task) => task.taskId === inspectorTaskId);
      return (found && found.objective) || "";
    } catch {
      return "";
    }
  }

  async function renderInspectorTools(tabBody, seq) {
    const traces = await readTraces();
    const root = document.createDocumentFragment();
    if (!traces || traces.traces.length === 0) {
      root.appendChild(el("div", "empty-inline", t("tasks.detail.noTimeline")));
      if (!stale(seq)) tabBody.replaceChildren(root);
      return;
    }
    const tools = new Map();
    for (const trace of traces.traces) {
      for (const tool of trace.toolsUsed || []) {
        tools.set(tool, (tools.get(tool) || 0) + 1);
      }
    }
    if (tools.size === 0) {
      root.appendChild(el("div", "empty-inline", t("common.none")));
    } else {
      for (const [tool, count] of tools) {
        root.appendChild(settingsRow(tool, el("span", "sr-value", String(count))));
      }
    }
    if (!stale(seq)) tabBody.replaceChildren(root);
  }

  async function renderInspectorRetries(tabBody, seq) {
    const traces = await readTraces();
    tabBody.replaceChildren(retryList(traces, "retries"));
    void seq;
  }

  async function renderInspectorFallback(tabBody, seq) {
    const traces = await readTraces();
    tabBody.replaceChildren(retryList(traces, "fallback"));
    void seq;
  }

  async function renderInspectorRecovery(tabBody, seq) {
    const traces = await readTraces();
    tabBody.replaceChildren(retryList(traces, "recovery"));
    void seq;
  }

  function retryList(traces, kind) {
    const root = document.createDocumentFragment();
    if (!traces || traces.traces.length === 0) {
      root.appendChild(el("div", "empty-inline", t("tasks.detail.noTimeline")));
      return root;
    }
    const list = el("div", "event-list");
    let shown = 0;
    for (const trace of traces.traces) {
      const match = kind === "retries" ? (trace.retries || 0) > 0 : kind === "fallback" ? trace.fallbackUsed : (trace.recoveryAttempts || 0) > 0;
      if (!match) continue;
      shown += 1;
      const row = el("div", "event-item");
      const body = el("div", "ev-body");
      const label = kind === "retries" ? `${trace.retries} ${t("monitor.retried")}` : kind === "fallback" ? t("monitor.fallbackUsed") : `${trace.recoveryAttempts} ${t("monitor.recoveryAttempted")}`;
      body.appendChild(el("div", "ev-event", `${trace.nodeId} · ${label}`));
      body.appendChild(el("div", "ev-meta", trace.model ? `${trace.model}@${trace.providerId}` : (trace.providerId || "")));
      row.appendChild(body);
      list.appendChild(row);
    }
    if (shown === 0) root.appendChild(el("div", "empty-inline", t("common.none")));
    else root.appendChild(list);
    return root;
  }

  async function renderInspectorAudit(tabBody, seq) {
    try {
      const audit = await aios.readAudit({ taskId: inspectorTaskId, limit: 100 });
      const root = document.createDocumentFragment();
      root.appendChild(integrityBadge(audit.integrity));
      const entries = audit.entries || [];
      if (entries.length === 0) {
        root.appendChild(el("div", "empty-inline", t("tasks.detail.noAudit")));
      } else {
        const list = el("div", "event-list");
        for (const entry of entries.slice().reverse()) {
          const row = el("div", "event-item");
          row.appendChild(el("span", "ev-time", shortTime(entry.timestamp)));
          const body = el("div", "ev-body");
          body.appendChild(el("div", "ev-event", entry.event));
          body.appendChild(el("div", "ev-meta", entry.nodeId || ""));
          row.appendChild(body);
          list.appendChild(row);
        }
        root.appendChild(list);
      }
      if (!stale(seq)) tabBody.replaceChildren(root);
    } catch (error) {
      if (!stale(seq)) tabBody.replaceChildren(errorBox(error));
    }
  }

  async function renderInspectorMemory(tabBody, seq) {
    try {
      const memory = await aios.readMemory(inspectorTaskId);
      const root = document.createDocumentFragment();
      const kind = memory.integrity === "VALID" ? "ok" : memory.integrity === "INVALID" ? "bad" : "unknown";
      root.appendChild(badge(kind, t(`memory.integrity.${memory.integrity.toLowerCase()}`)));
      if (memory.digest) root.appendChild(el("div", "stat-sub", `${t("common.digest")}: ${memory.digest}`));
      const entries = memory.entries || [];
      if (entries.length === 0) {
        root.appendChild(el("div", "empty-inline", t("tasks.detail.noMemory")));
      } else {
        const list = el("div", "memory-list");
        for (const entry of entries) {
          const card = el("div", "memory-item");
          card.appendChild(el("div", "mem-meta", `${entry.nodeId} · ${fmtTime(entry.recordedAt)}`));
          card.appendChild(el("div", "mem-content", entry.content));
          list.appendChild(card);
        }
        root.appendChild(list);
      }
      if (!stale(seq)) tabBody.replaceChildren(root);
    } catch (error) {
      if (!stale(seq)) tabBody.replaceChildren(errorBox(error));
    }
  }

  function dgItem(label, node) {
    const item = el("div", "dg-item");
    item.appendChild(el("div", "dg-label", label));
    const wrap = el("div", "dg-value");
    if (typeof node === "string") wrap.textContent = node;
    else wrap.appendChild(node);
    item.appendChild(wrap);
    return item;
  }

  /* ---------------------------------------------------------------- */
  /* Polling                                                            */
  /* ---------------------------------------------------------------- */

  let refreshTimer = null;

  function restartPolling() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => {
      pollHealth();
      const seq = ++renderSeq;
      if (["dashboard", "tasks", "agents", "monitor"].includes(currentScreen)) {
        renderScreen().catch(() => { void seq; });
      }
    }, refreshSeconds * 1000);
  }

  /* ---------------------------------------------------------------- */
  /* First-run setup overlay (Phase 3)                                 */
  /* ---------------------------------------------------------------- */

  const SETUP_CLOUD_IDS = ["gemini", "openai", "anthropic", "openrouter", "mistral", "deepseek", "groq"];

  let setupOpen = false;
  let setupBusy = false;
  const setupInputs = new Map();
  const setupChips = new Map();

  /** First launch (setup not completed) shows the provider setup overlay. */
  async function maybeShowSetup() {
    try {
      const status = await aios.setupStatus();
      if (status && !status.completed) openSetupOverlay(status);
    } catch (error) {
      // setup availability is best-effort: the app still works without it
    }
  }

  function openSetupOverlay(status) {
    if (setupOpen) return;
    setupOpen = true;
    setupBusy = false;
    const overlay = $("setup-overlay");
    overlay.classList.remove("hidden");
    $("setup-title").textContent = t("setup.title");
    $("setup-subtitle").textContent = t("setup.subtitle");
    $("setup-privacy").textContent = t("setup.privacy");
    $("setup-storage").textContent = t(status && status.storage === "dpapi" ? "setup.storage.dpapi" : "setup.storage.session");
    $("setup-test").textContent = t("setup.actions.test");
    $("setup-save").textContent = t("setup.actions.save");
    $("setup-skip").textContent = t("setup.actions.skip");
    $("setup-errors").replaceChildren();

    const container = $("setup-providers");
    container.replaceChildren();
    setupInputs.clear();
    setupChips.clear();

    for (const providerId of SETUP_CLOUD_IDS) {
      const fact = status ? status.providers.find((provider) => provider.providerId === providerId) : undefined;
      const configured = Boolean(fact && fact.configured);
      const row = el("div", "setup-row");
      const labelWrap = el("div", "setup-row-label");
      labelWrap.appendChild(el("span", "setup-provider-name", t(`setup.provider.${providerId}`)));
      if (configured) labelWrap.appendChild(badge("ok", t("setup.configured")));

      const fieldWrap = el("div", "setup-row-field");
      const input = document.createElement("input");
      input.type = "password";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = configured ? t("setup.maskedPlaceholder") : "";
      const chip = el("span", "setup-chip", "");
      const toggle = el("button", "btn small", t("setup.show"));
      const clear = el("button", "btn small ghost", t("setup.clear"));
      toggle.type = "button";
      clear.type = "button";
      toggle.addEventListener("click", () => {
        const showing = input.type === "text";
        input.type = showing ? "password" : "text";
        toggle.textContent = t(showing ? "setup.show" : "setup.hide");
      });
      clear.addEventListener("click", () => {
        input.value = "";
        chip.textContent = "";
        chip.classList.remove("ok", "bad");
      });
      fieldWrap.appendChild(input);
      fieldWrap.appendChild(toggle);
      fieldWrap.appendChild(clear);
      fieldWrap.appendChild(chip);
      row.appendChild(labelWrap);
      row.appendChild(fieldWrap);
      container.appendChild(row);
      setupInputs.set(providerId, input);
      setupChips.set(providerId, chip);
    }

    const localWrap = $("setup-local");
    localWrap.replaceChildren();
    localWrap.appendChild(el("div", "setup-local-title", t("setup.local.title")));
    for (const runtime of (status && status.local ? status.local : [])) {
      const row = el("div", "setup-row local");
      row.appendChild(el("span", "setup-provider-name", t(`setup.local.${runtime.runtimeId}`)));
      row.appendChild(badge(runtime.running ? "ok" : "unknown", t(runtime.running ? "setup.local.running" : "setup.local.offline")));
      localWrap.appendChild(row);
    }
  }

  function collectSetupInputs() {
    const inputs = [];
    for (const providerId of SETUP_CLOUD_IDS) {
      const input = setupInputs.get(providerId);
      if (input && input.value.trim().length > 0) {
        inputs.push({ providerId, apiKey: input.value.trim() });
      }
    }
    return inputs;
  }

  async function runSetupTests() {
    if (setupBusy) return;
    setupBusy = true;
    $("setup-test").disabled = true;
    $("setup-test").textContent = t("setup.actions.testing");
    $("setup-errors").replaceChildren();
    try {
      const result = await aios.setupConnections(collectSetupInputs());
      for (const check of result.checks) {
        const chip = setupChips.get(check.providerId);
        if (!chip) continue;
        chip.classList.remove("ok", "bad");
        chip.classList.add(check.status === "ok" ? "ok" : "bad");
        chip.textContent = check.status === "ok"
          ? t("setup.check.ok")
          : `${t("setup.check.failed")}: ${check.message}`;
      }
    } catch (error) {
      $("setup-errors").appendChild(el("div", "setup-error", `[${error.code || "UNKNOWN"}] ${error.message || String(error)}`));
    } finally {
      setupBusy = false;
      $("setup-test").disabled = false;
      $("setup-test").textContent = t("setup.actions.test");
    }
  }

  async function saveSetup() {
    if (setupBusy) return;
    setupBusy = true;
    try {
      await aios.setupSave(collectSetupInputs(), { skip: false });
      closeSetupOverlay();
    } catch (error) {
      $("setup-errors").appendChild(el("div", "setup-error", `[${error.code || "UNKNOWN"}] ${error.message || String(error)}`));
    } finally {
      setupBusy = false;
    }
  }

  async function skipSetup() {
    if (setupBusy) return;
    setupBusy = true;
    try {
      await aios.setupSave([], { skip: true });
      closeSetupOverlay();
    } catch (error) {
      $("setup-errors").appendChild(el("div", "setup-error", `[${error.code || "UNKNOWN"}] ${error.message || String(error)}`));
    } finally {
      setupBusy = false;
    }
  }

  function closeSetupOverlay() {
    setupOpen = false;
    const overlay = $("setup-overlay");
    overlay.classList.add("hidden");
    for (const input of setupInputs.values()) input.value = "";
    setupInputs.clear();
    setupChips.clear();
    renderScreen().catch(() => {});
  }

  /* ---------------------------------------------------------------- */
  /* Command palette (Ctrl+K — real actions only)                      */
  /* ---------------------------------------------------------------- */

  let paletteOpen = false;
  let paletteIndex = 0;
  let paletteMatches = [];

  function paletteActions() {
    const actions = [];
    for (const group of R.GROUPS) {
      for (const screen of group.screens) {
        if (!R.canShow(screen, mode)) continue;
        actions.push({
          id: `nav-${screen}`,
          groupLabel: t(R.groupTitleKey(group.id)),
          iconName: ICON_BY_SCREEN[screen] || "dot",
          label: t(R.screenTitleKey(screen)),
          keywords: `${screen} ${t(R.screenTitleKey(screen))}`.toLowerCase(),
          run: () => navigate(screen),
        });
      }
    }
    const actionGroup = t("palette.actions");
    actions.push({
      id: "action-mode",
      groupLabel: actionGroup,
      iconName: mode === "developer" ? "cpu" : "layers",
      label: t(mode === "developer" ? "mode.toNormal" : "mode.toDeveloper"),
      keywords: t(mode === "developer" ? "mode.toNormal" : "mode.toDeveloper").toLowerCase(),
      run: () => setMode(mode === "developer" ? "normal" : "developer"),
    });
    actions.push({
      id: "action-new-task",
      groupLabel: actionGroup,
      iconName: "plus",
      label: t("palette.newTask"),
      keywords: t("palette.newTask").toLowerCase(),
      run: () => navigate("command"),
    });
    actions.push({
      id: "action-refresh",
      groupLabel: actionGroup,
      iconName: "refresh",
      label: t("palette.refresh"),
      keywords: t("palette.refresh").toLowerCase(),
      run: () => { renderScreen().catch(() => {}); },
    });
    actions.push({
      id: "action-theme",
      groupLabel: actionGroup,
      iconName: theme === "light" ? "moon" : "sun",
      label: t("palette.theme"),
      keywords: t("palette.theme").toLowerCase(),
      run: () => setTheme(theme === "light" ? "dark" : "light"),
    });
    return actions;
  }

  function paletteMatchesFor(query) {
    const q = (query || "").trim().toLowerCase();
    const actions = paletteActions();
    if (!q) return actions;
    return actions.filter((action) => action.keywords.includes(q) || action.label.toLowerCase().includes(q));
  }

  function footHint(keys, label) {
    const span = el("span", null, "");
    for (const key of keys) {
      span.appendChild(el("kbd", "kbd", key));
      span.appendChild(document.createTextNode(" "));
    }
    span.appendChild(document.createTextNode(label));
    return span;
  }

  function renderPalette() {
    const list = $("palette-list");
    const empty = $("palette-empty");
    paletteMatches = paletteMatchesFor($("palette-input").value);
    list.replaceChildren();
    if (paletteMatches.length === 0) {
      empty.classList.remove("hidden");
      empty.textContent = t("palette.empty");
      paletteIndex = -1;
      return;
    }
    empty.classList.add("hidden");
    paletteIndex = Math.max(0, Math.min(paletteIndex, paletteMatches.length - 1));
    paletteMatches.forEach((action, index) => {
      const item = el("li", "palette-item");
      item.dataset.index = String(index);
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(index === paletteIndex));
      item.appendChild(icon(action.iconName));
      item.appendChild(el("span", "pi-label", action.label));
      item.appendChild(el("span", "pi-group", action.groupLabel));
      item.addEventListener("click", () => {
        action.run();
        closePalette();
      });
      item.addEventListener("pointermove", () => {
        paletteIndex = index;
        updatePaletteSelection();
      });
      list.appendChild(item);
    });
    updatePaletteSelection();
  }

  function updatePaletteSelection() {
    const items = $("palette-list").querySelectorAll(".palette-item");
    items.forEach((item, index) => {
      item.setAttribute("aria-selected", String(index === paletteIndex));
    });
  }

  function openPalette() {
    if (paletteOpen) return;
    paletteOpen = true;
    $("palette").classList.remove("hidden");
    $("palette-backdrop").classList.remove("hidden");
    const input = $("palette-input");
    input.placeholder = t("palette.placeholder");
    input.value = "";
    paletteIndex = 0;
    renderPalette();
    $("palette-foot").replaceChildren(
      footHint(["↑", "↓"], t("palette.foot.navigate")),
      footHint(["Enter"], t("palette.foot.select")),
      footHint(["Esc"], t("palette.foot.close"))
    );
    input.focus();
  }

  function closePalette() {
    if (!paletteOpen) return;
    paletteOpen = false;
    $("palette").classList.add("hidden");
    $("palette-backdrop").classList.add("hidden");
    $("palette-input").blur();
    const trigger = $("tb-palette");
    if (trigger) trigger.focus();
  }

  function togglePalette() {
    if (paletteOpen) closePalette();
    else openPalette();
  }

  function runPaletteSelection() {
    const action = paletteMatches[paletteIndex];
    if (!action) return;
    action.run();
    closePalette();
  }

  /* ---------------------------------------------------------------- */
  /* Wiring                                                             */
  /* ---------------------------------------------------------------- */

  document.addEventListener("DOMContentLoaded", () => {
    buildNav();
    applyTheme();
    document.documentElement.dataset.mode = mode;
    updateModeButton();

    const langSelectEl = $("tb-lang");
    langSelectEl.replaceChildren();
    for (const code of window.AIOSI18N.LOCALES) {
      langSelectEl.appendChild(new Option(t("lang.name"), code));
    }
    langSelectEl.value = i18n.getLang();
    langSelectEl.addEventListener("change", () => setLanguage(langSelectEl.value));

    const themeBtn = $("tb-theme");
    themeBtn.addEventListener("click", () => setTheme(theme === "light" ? "dark" : "light"));

    const modeBtn = $("tb-mode");
    modeBtn.addEventListener("click", () => setMode(mode === "developer" ? "normal" : "developer"));

    const refreshBtn = $("tb-refresh");
    refreshBtn.innerHTML = ICONS.refresh || "";
    refreshBtn.addEventListener("click", () => {
      renderScreen().catch(() => {});
    });

    const paletteBtn = $("tb-palette");
    paletteBtn.innerHTML = ICONS.search || "";
    paletteBtn.title = t("palette.title");
    paletteBtn.addEventListener("click", togglePalette);
    paletteBtn.appendChild(el("kbd", "kbd", t("palette.shortcut")));
    $("tb-lang-wrap").title = t("topbar.language");
    $("palette-esc").textContent = t("palette.esc");

    $("palette-input").addEventListener("input", () => {
      paletteIndex = 0;
      renderPalette();
    });
    $("palette").addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePalette();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        if (paletteMatches.length > 0) {
          paletteIndex = (paletteIndex + 1) % paletteMatches.length;
          updatePaletteSelection();
        }
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (paletteMatches.length > 0) {
          paletteIndex = (paletteIndex - 1 + paletteMatches.length) % paletteMatches.length;
          updatePaletteSelection();
        }
      } else if (event.key === "Enter") {
        event.preventDefault();
        runPaletteSelection();
      }
    });
    $("palette-backdrop").addEventListener("click", closePalette);
    document.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        togglePalette();
      } else if ((event.ctrlKey || event.metaKey) && (event.shiftKey && event.key.toLowerCase() === "m")) {
        event.preventDefault();
        setMode(mode === "developer" ? "normal" : "developer");
      }
    });

    $("inspector-backdrop").addEventListener("click", closeInspector);

    $("setup-test").addEventListener("click", runSetupTests);
    $("setup-save").addEventListener("click", saveSetup);
    $("setup-skip").addEventListener("click", skipSetup);

    window.addEventListener("hashchange", onHashChange);
    onHashChange();

    applyLanguageToDocument();
    pollHealth();
    maybeShowSetup();
    restartPolling();

    if (currentParams.task) openInspector(currentParams.task);
  });

  function applyLanguageToDocument() {
    document.documentElement.lang = i18n.getLang();
    document.documentElement.dir = i18n.dir();
  }
})();
