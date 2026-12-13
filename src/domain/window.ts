// Window math. Every function takes `now` as an argument; nothing reads the clock.
import type { TimeWindow } from "./types.js";

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export function startOfUtcDay(ms: number): number {
  return ms - (((ms % DAY_MS) + DAY_MS) % DAY_MS);
}

/** The last `days` UTC calendar days, today included, ending at `nowMs`. */
export function utcDayWindow(nowMs: number, days: number): TimeWindow {
  return { fromMs: startOfUtcDay(nowMs) - (days - 1) * DAY_MS, toMs: nowMs };
}

export function hoursWindow(nowMs: number, hours: number): TimeWindow {
  return { fromMs: nowMs - hours * HOUR_MS, toMs: nowMs };
}

export function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

export function utcDateKey(ms: number): string {
  return toIso(ms).slice(0, 10);
}

/** The window and covered_from fields shared by the windowed tool results. `extra` joins the window object. */
export function windowJson(window: TimeWindow, coveredFromMs: number, extra: Record<string, number> = {}) {
  return {
    window: { from: toIso(window.fromMs), to: toIso(window.toMs), ...extra },
    covered_from: toIso(coveredFromMs),
  };
}
