/* AI OS Desktop — chart geometry helpers (pure, no DOM dependency).
 *
 * Computes honest geometry for the Control Center's lightweight SVG charts:
 *  - quotaPercent: used percentage from remaining/limit — returns null
 *    whenever the data is absent or the limit is not positive, so the UI can
 *    render "UNKNOWN" instead of a fabricated 0%.
 *  - activityBuckets: groups ISO timestamps into local day buckets (0 for
 *    days with no events). Never invents events.
 *  - barLayout: scales values into SVG rect geometry that fits the box.
 */
(function (global) {
  "use strict";

  /** Percent of a quota that is already used. null = cannot be known. */
  function quotaPercent(remaining, limit) {
    if (typeof remaining !== "number" || !Number.isFinite(remaining)) return null;
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) return null;
    if (remaining <= 0) return 100;
    const used = Math.max(0, Math.min(1, (limit - remaining) / limit));
    return Math.round(used * 100);
  }

  function localDayKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  /** Bucket ISO timestamps into the last `dayCount` local days (oldest first). */
  function activityBuckets(timestamps, dayCount, now) {
    const anchor = now && typeof now.getFullYear === "function" ? now : new Date();
    const days = [];
    for (let i = dayCount - 1; i >= 0; i--) {
      const day = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - i);
      days.push({ key: localDayKey(day), label: String(day.getDate()), count: 0 });
    }
    const byKey = new Map(days.map((day) => [day.key, day]));
    const first = days[0] ? days[0].key : null;
    const last = days[days.length - 1] ? days[days.length - 1].key : null;
    if (first && last) {
      for (const timestamp of timestamps) {
        const parsed = new Date(timestamp);
        if (Number.isNaN(parsed.getTime())) continue;
        const key = localDayKey(parsed);
        if (key >= first && key <= last) {
          const bucket = byKey.get(key);
          if (bucket) bucket.count += 1;
        }
      }
    }
    return days;
  }

  /** Scale values into SVG bar geometry. Returns { bars, max }. */
  function barLayout(values, width, height, gap) {
    const max = values.length > 0 ? Math.max(0, ...values) : 0;
    const bars = [];
    const step = values.length > 0 ? width / values.length : 0;
    const barWidth = Math.max(0, step - gap);
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      const h = max > 0 ? Math.round((Math.max(0, value) / max) * height) : 0;
      bars.push({ x: Math.round(i * step), y: Math.round(height - h), w: Math.round(barWidth), h });
    }
    return { bars, max };
  }

  global.AIOS_CHART = { quotaPercent, activityBuckets, barLayout, localDayKey };
})(globalThis);
