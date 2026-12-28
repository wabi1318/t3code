import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";

/** Share of the latest request's input read from the prompt cache; adapters count cached input inside input. */
export function resolveCacheHitPercentage(
  usage: Pick<
    ContextWindowSnapshot,
    "inputTokens" | "cachedInputTokens" | "lastInputTokens" | "lastCachedInputTokens"
  > | null,
): number | null {
  if (usage === null) return null;
  const hasLast = usage.lastInputTokens != null && usage.lastCachedInputTokens != null;
  const input = hasLast ? usage.lastInputTokens : usage.inputTokens;
  const cached = hasLast ? usage.lastCachedInputTokens : usage.cachedInputTokens;
  if (input == null || cached == null || input <= 0) return null;
  return Math.min(100, (cached / input) * 100);
}

/** Turns the user started: steering messages join their run instead of adding one. */
export function countUserTurns(
  entries: ReadonlyArray<{ readonly item: ThreadStructureTurnItem }>,
): number {
  const runIds = new Set<string>();
  for (const { item } of entries) {
    if (item.type === "user_message" && item.runId !== null) runIds.add(item.runId);
  }
  return runIds.size;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// Past two days, a count of hours is harder to read at a glance than days.
const HOURS_LABEL_LIMIT_MS = 2 * DAY_MS;

/** A short duration in the largest whole unit, such as `42m`, `3h` or `2d`, in the locale's units. */
export function formatCacheDuration(ms: number, locale: string | undefined): string {
  const format = (value: number, unit: "minute" | "hour" | "day") =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "narrow" }).format(value);
  if (ms < MINUTE_MS) return `<${format(1, "minute")}`;
  if (ms < HOUR_MS) return format(Math.floor(ms / MINUTE_MS), "minute");
  if (ms < HOURS_LABEL_LIMIT_MS) return format(Math.floor(ms / HOUR_MS), "hour");
  return format(Math.floor(ms / DAY_MS), "day");
}

/**
 * When the whole minutes between `nowMs` and `anchorMs` next change: counting down to a deadline
 * (`until`, which last changes at the deadline itself) or up from a start (`since`).
 */
export function nextMinuteChangeMs(
  anchorMs: number,
  nowMs: number,
  direction: "until" | "since",
): number | null {
  if (direction === "since") {
    return anchorMs + (Math.floor(Math.max(0, nowMs - anchorMs) / MINUTE_MS) + 1) * MINUTE_MS;
  }
  const minutes = Math.floor(Math.max(0, anchorMs - nowMs) / MINUTE_MS);
  if (minutes === 0) return nowMs < anchorMs ? anchorMs : null;
  // The count drops once strictly less than `minutes` whole minutes remain.
  return anchorMs - minutes * MINUTE_MS + 1;
}
