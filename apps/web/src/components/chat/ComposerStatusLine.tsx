import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  derivePromptCacheLifetime,
  type ContextWindowSnapshot,
  type PromptCacheUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { part, plural, useGT } from "gt-react";
import { Fragment, useState } from "react";

import { useDeadlinePassed } from "~/hooks/useDeadline";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { cn } from "~/lib/utils";
import {
  formatCacheDuration,
  nextMinuteChangeMs,
  resolveCacheHitPercentage,
} from "./ComposerStatusLine.logic";

/**
 * This device's `Date.now()`, re-read when the whole minutes to or from `anchorMs` change and on
 * each minute tick, so a count of minutes taken from it is exact and follows a clock set back.
 */
function useNowForMinutes(
  anchorMs: number | null,
  direction: "until" | "since",
  minute: string,
): number {
  const [reading, setReading] = useState(() => ({
    anchorMs,
    minute,
    handledChangeMs: null as number | null,
    nowMs: Date.now(),
  }));
  const changeMs =
    anchorMs === null ? null : nextMinuteChangeMs(anchorMs, reading.nowMs, direction);
  const changed = useDeadlinePassed(changeMs);
  // Each passed change re-reads once: a clock stepped back can leave the same one in place.
  // The clock is read inside the updater: the compiler caches a bare `Date.now()` in render.
  if (reading.anchorMs !== anchorMs || reading.minute !== minute)
    setReading(() => ({ anchorMs, minute, handledChangeMs: null, nowMs: Date.now() }));
  else if (changed && reading.handledChangeMs !== changeMs)
    setReading(() => ({ anchorMs, minute, handledChangeMs: changeMs, nowMs: Date.now() }));
  return reading.nowMs;
}

export function ComposerStatusLine(props: {
  environmentId: EnvironmentId;
  harness: string | null;
  contextWindow: ContextWindowSnapshot | null;
  promptCacheUsage: PromptCacheUsage | null;
  turns: number;
  /** Older turns are not loaded, so the count is a lower bound. */
  hasUnloadedTurns: boolean;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { contextWindow } = props;
  const cacheHit = resolveCacheHitPercentage(contextWindow);
  // Cache times are on the host's clock, which a remote host may not share with this device. The
  // offset can change on reconnect, so it is read again on every minute tick.
  const minute = useNowMinute();
  const minuteMs = Date.parse(`${minute}:00.000Z`);
  const hostOffsetMs = toServerClock(props.environmentId, minuteMs) - minuteMs;
  const lifetime = derivePromptCacheLifetime(props.promptCacheUsage);
  const deadlineMs = lifetime?.kind === "expires" ? lifetime.expiresAtMs - hostOffsetMs : null;
  const lastRequestMs =
    lifetime?.kind === "unknown" ? lifetime.lastRequestAtMs - hostOffsetMs : null;
  const nowUntilExpiryMs = useNowForMinutes(deadlineMs, "until", minute);
  const expired = deadlineMs !== null && nowUntilExpiryMs >= deadlineMs;
  const nowSinceRequestMs = useNowForMinutes(lastRequestMs, "since", minute);
  const promptCache =
    deadlineMs !== null
      ? expired
        ? gt`cache expired`
        : gt`cache ${{ duration: formatCacheDuration(deadlineMs - nowUntilExpiryMs, locale) }} left`
      : lastRequestMs !== null
        ? gt`cache unknown, idle ${{ duration: formatCacheDuration(nowSinceRequestMs - lastRequestMs, locale) }}`
        : null;
  const context =
    contextWindow === null
      ? gt`ctx n/a`
      : contextWindow.maxTokens != null && contextWindow.usedPercentage !== null
        ? `ctx ${formatContextWindowTokens(contextWindow.maxTokens, locale)} ${contextWindow.usedPercentage.toFixed(1)}%`
        : gt`ctx ${{ tokens: formatContextWindowTokens(contextWindow.usedTokens, locale) }} used`;
  const turns = props.hasUnloadedTurns
    ? gt`${{ count: props.turns }}+ turns`
    : gt`${plural({ count: props.turns }, { one: "1 turn", other: part`${{ count: props.turns }} turns` })}`;
  const entries: ReadonlyArray<
    readonly [key: string, text: string | null, warning?: boolean | undefined]
  > = [
    ["harness", props.harness],
    ["context", context],
    [
      "cache",
      cacheHit === null ? gt`cache hit n/a` : gt`cache hit ${{ percent: Math.round(cacheHit) }}%`,
    ],
    ["prompt-cache", promptCache, expired],
    ["turns", turns],
  ];
  const parts = entries.flatMap(([key, text, warning]) =>
    text ? [[key, text, warning === true] as const] : [],
  );

  return (
    <div
      data-chat-composer-status-line="true"
      className="hidden min-w-0 items-center gap-2 overflow-hidden px-4 pt-1 pb-2 font-mono text-2xs text-muted-foreground tabular-nums sm:flex"
    >
      {parts.map(([key, text, warning], index) => (
        <Fragment key={key}>
          {index > 0 ? (
            <span aria-hidden="true" className="shrink-0 text-muted-foreground/40">
              ·
            </span>
          ) : null}
          <span className={cn("min-w-0 truncate whitespace-nowrap", warning && "text-warning")}>
            {text}
          </span>
        </Fragment>
      ))}
    </div>
  );
}
