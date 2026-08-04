/* AI OS Desktop — i18n runtime (pure, no DOM dependency).
 *
 * Loads dictionaries from globalThis.AIOS_LOCALES (populated by
 * locales/*.js), validates the language against the supported set, provides
 * interpolation, number/date formatting and direction resolution. The DOM
 * application layer calls applyToDocument() itself; this module never
 * touches the DOM so it is unit-testable headlessly with node --test.
 */
(function (global) {
  "use strict";

  const LOCALES = ["en", "ar", "fr", "es", "it"];
  const RTL = new Set(["ar"]);
  const FALLBACK = "en";

  function isSupported(code) {
    return LOCALES.includes(code);
  }

  function isRtl(code) {
    return RTL.has(code);
  }

  function dirFor(code) {
    return isRtl(code) ? "rtl" : "ltr";
  }

  function leafKeys(dict) {
    return Object.keys(dict).sort();
  }

  function missingKeys(expected, dict) {
    return expected.filter((key) => !(key in dict));
  }

  function extraKeys(expected, dict) {
    return leafKeys(dict).filter((key) => !expected.includes(key));
  }

  function format(value, params) {
    if (!params) return value;
    return String(value).replace(/\{(\w+)\}/gu, (match, name) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
    );
  }

  function createI18n(lang) {
    const dictionaries = global.AIOS_LOCALES || {};
    let current = isSupported(lang) ? lang : FALLBACK;

    function setLang(next) {
      if (!isSupported(next)) return false;
      current = next;
      return true;
    }

    function getLang() {
      return current;
    }

    function has(key) {
      return typeof dictionaries[current]?.[key] === "string" || typeof dictionaries[FALLBACK]?.[key] === "string";
    }

    function t(key, params) {
      const value = dictionaries[current]?.[key] ?? dictionaries[FALLBACK]?.[key];
      if (typeof value !== "string") return key;
      return format(value, params);
    }

    function number(value, opts) {
      try {
        return new Intl.NumberFormat(current, opts).format(value);
      } catch {
        return String(value);
      }
    }

    function dateTime(value) {
      try {
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return String(value);
        return new Intl.DateTimeFormat(current, { dateStyle: "medium", timeStyle: "medium" }).format(d);
      } catch {
        return String(value);
      }
    }

    function duration(ms) {
      if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
      const seconds = Math.max(0, Math.floor(ms / 1000));
      if (seconds < 60) return `${seconds}${t("common.unit.seconds")}`;
      const minutes = Math.floor(seconds / 60);
      if (minutes < 60) return `${minutes}${t("common.unit.minutes")}`;
      const hours = Math.floor(minutes / 60);
      return `${hours}${t("common.unit.hours")}`;
    }

    return { setLang, getLang, isRtl: () => isRtl(current), dir: () => dirFor(current), has, t, number, dateTime, duration };
  }

  global.AIOSI18N = { LOCALES, RTL, FALLBACK, isSupported, isRtl, dirFor, leafKeys, missingKeys, extraKeys, createI18n };
})(globalThis);
