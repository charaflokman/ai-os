"use strict";

/* Inline SVG icon set (stroke = currentColor, 24x24 viewBox). */

window.AIOS_ICONS = (() => {
  const S = (paths) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

  return {
    dashboard: S(`<rect x="3" y="3" width="7.5" height="9" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="5" rx="1.5"/><rect x="13.5" y="11" width="7.5" height="10" rx="1.5"/><rect x="3" y="15" width="7.5" height="6" rx="1.5"/>`),
    command: S(`<path d="M9 17l5-5-5-5"/><path d="M14 17l5-5-5-5"/>`),
    tasks: S(`<path d="M9 6h11"/><path d="M9 12h11"/><path d="M9 18h11"/><path d="M3.5 6l1 1 2-2"/><path d="M3.5 12l1 1 2-2"/><path d="M3.5 18l1 1 2-2"/>`),
    providers: S(`<rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/>`),
    models: S(`<rect x="4" y="4" width="16" height="10" rx="2"/><path d="M8 18h8"/><path d="M12 14v4"/>`),
    quota: S(`<path d="M12 3v3"/><path d="M12 18v3"/><path d="M3 12h3"/><path d="M18 12h3"/><path d="M5.6 5.6l2.1 2.1"/><path d="M16.3 16.3l2.1 2.1"/><path d="M5.6 18.4l2.1-2.1"/><path d="M16.3 7.7l2.1-2.1"/><circle cx="12" cy="12" r="2.2"/>`),
    agents: S(`<rect x="4" y="8" width="16" height="11" rx="2.5"/><path d="M12 8V4.5"/><circle cx="12" cy="4" r="1.6"/><circle cx="9" cy="13" r="1.2"/><circle cx="15" cy="13" r="1.2"/><path d="M9 16.4c.8.6 1.9.9 3 .9s2.2-.3 3-.9"/>`),
    activity: S(`<path d="M3 12h4l2.5-7 5 14 2.5-7h4"/>`),
    graph: S(`<circle cx="5" cy="6" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/><path d="M6.7 7.2l10.9-1.6"/><path d="M7.1 16.3l10.6.3"/><path d="M6.4 8.2l.9 7.5"/><path d="M17.3 7.2l.5 8.5"/>`),
    audit: S(`<path d="M12 3l7 2.8v5.4c0 4.4-3 7.6-7 8.8-4-1.2-7-4.4-7-8.8V5.8z"/><path d="M9 11.5l2 2 4-4.5"/>`),
    memory: S(`<ellipse cx="12" cy="5" rx="8" ry="2.5"/><path d="M4 5v7c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5V5"/><path d="M4 12v7c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5v-7"/>`),
    failures: S(`<path d="M12 3l9.5 16.5H2.5z"/><path d="M12 9.5v4"/><path d="M12 16.5v.01"/>`),
    doctor: S(`<path d="M7 16.5c-1.7-1-3-2.9-3-5 0-3 2-5.5 4.5-5.5.9 0 1.7.4 2.3 1 .5-.6 1.4-1 2.3-1 2.5 0 4.5 2.5 4.5 5.5 0 2.1-1.3 4-3 5"/><path d="M4.5 20h15"/><path d="M6.5 20v-3"/><path d="M9.5 20v-2"/><path d="M12.5 20v-3"/><path d="M15.5 20v-2"/><path d="M18 20v-3"/>`),
    settings: S(`<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.98 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.98a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09c0 .68.4 1.3 1.03 1.56a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9c.26.63.88 1.03 1.56 1.03H21a2 2 0 1 1 0 4h-.09c-.68 0-1.3.4-1.56 1.03z"/>`),
    sun: S(`<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.5"/><path d="M12 19v2.5"/><path d="M2.5 12H5"/><path d="M19 12h2.5"/><path d="M4.9 4.9l1.8 1.8"/><path d="M17.3 17.3l1.8 1.8"/><path d="M19.1 4.9l-1.8 1.8"/><path d="M6.7 17.3l-1.8 1.8"/>`),
    moon: S(`<path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11z"/>`),
    refresh: S(`<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>`),
    plus: S(`<path d="M12 5v14"/><path d="M5 12h14"/>`),
    view: S(`<path d="M3.5 12s3.5-6 8.5-6 8.5 6 8.5 6-3.5 6-8.5 6-8.5-6-8.5-6z"/><circle cx="12" cy="12" r="2.5"/>`),
    clock: S(`<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.2 2"/>`),
    check: S(`<path d="M4.5 12.5l5 5 10-11"/>`),
    close: S(`<path d="M5 5l14 14"/><path d="M19 5L5 19"/>`),
    chevron: S(`<path d="M9 6l6 6-6 6"/>`),
    info: S(`<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><path d="M12 7.8v.01"/>`),
    alert: S(`<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.5"/><path d="M12 16v.01"/>`),
    search: S(`<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/>`),
    copy: S(`<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>`),
    key: S(`<circle cx="8" cy="15" r="4.5"/><path d="M11 12l8.5-8.5"/><path d="M16 7l3 3"/><path d="M13.5 9.5l2 2"/>`),
    plug: S(`<path d="M9 7V3.5"/><path d="M15 7V3.5"/><path d="M7 7h10v4a5 5 0 0 1-10 0z"/><path d="M12 16v4.5"/>`),
    play: S(`<path d="M8 5.5l11 6.5-11 6.5z"/>`),
    pause: S(`<path d="M9 5.5v13"/><path d="M15 5.5v13"/>`),
    dot: S(`<circle cx="12" cy="12" r="4.5"/>`),
    swap: S(`<path d="M8 4v13"/><path d="M8 17l-3.5-3.5"/><path d="M16 20V7"/><path d="M16 7l3.5 3.5"/>`),
    file: S(`<path d="M6 3h9l5 5v13H6z"/><path d="M14 3v6h6"/><path d="M9 13h7"/><path d="M9 17h5"/>`),
    shield: S(`<path d="M12 3l7 2.8v5.4c0 4.4-3 7.6-7 8.8-4-1.2-7-4.4-7-8.8V5.8z"/>`),
    layers: S(`<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/><path d="M3 17.5l9 5 9-5"/>`),
    cpu: S(`<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2.5v3.5"/><path d="M15 2.5v3.5"/><path d="M9 18v3.5"/><path d="M15 18v3.5"/><path d="M2.5 9H6"/><path d="M2.5 15H6"/><path d="M18 9h3.5"/><path d="M18 15h3.5"/>`),
  };
})();
