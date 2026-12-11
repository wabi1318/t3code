import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import {
  countUserTurns,
  formatCacheDuration,
  nextMinuteChangeMs,
  resolveCacheHitPercentage,
} from "./ComposerStatusLine.logic";

const usage = (
  inputTokens: number | null,
  cachedInputTokens: number | null,
  lastInputTokens: number | null = null,
  lastCachedInputTokens: number | null = null,
) => ({ inputTokens, cachedInputTokens, lastInputTokens, lastCachedInputTokens });

describe("resolveCacheHitPercentage", () => {
  it.each([
    ["the latest request when reported", usage(1000, 100, 200, 150), 75],
    ["totals without a latest request", usage(1000, 250), 25],
    ["no input yet", usage(0, 0), null],
    ["no cache report", usage(1000, null), null],
  ] as const)("uses %s", (_, snapshot, expected) => {
    expect(resolveCacheHitPercentage(snapshot)).toBe(expected);
  });
});

describe("countUserTurns", () => {
  it("counts runs with a user message, so steering adds none", () => {
    const item = (type: string, runId: string | null) =>
      ({ item: { type, runId } }) as unknown as { item: ThreadStructureTurnItem };
    expect(
      countUserTurns([
        item("user_message", "run-1"),
        item("assistant_message", "run-1"),
        item("user_message", "run-1"),
        item("user_message", "run-2"),
        item("user_message", null),
      ]),
    ).toBe(2);
  });
});

describe("formatCacheDuration", () => {
  const MINUTE_MS = 60_000;
  it.each([
    ["under a minute", 30_000, "<1m"],
    ["whole minutes", 42.5 * MINUTE_MS, "42m"],
    ["hours from an hour", 3 * 60 * MINUTE_MS + 59 * MINUTE_MS, "3h"],
    ["days from two days", 50 * 60 * MINUTE_MS, "2d"],
  ] as const)("shows %s", (_, ms, text) => {
    expect(formatCacheDuration(ms, "en")).toBe(text);
  });
});

describe("nextMinuteChangeMs", () => {
  const MINUTE_MS = 60_000;
  const anchorMs = Date.parse("2026-12-11T12:01:05.000Z");
  it.each([
    ["a countdown in its last minute", anchorMs - 6_000, "until", anchorMs],
    ["a countdown exactly a minute out", anchorMs - MINUTE_MS, "until", anchorMs - MINUTE_MS + 1],
    ["a countdown just over a minute out", anchorMs - 65_000, "until", anchorMs - MINUTE_MS + 1],
    ["a countdown past its deadline", anchorMs + 1_000, "until", null],
    ["a count up in its first minute", anchorMs + 10_000, "since", anchorMs + MINUTE_MS],
    ["a count up after 1m40s", anchorMs + 100_000, "since", anchorMs + 2 * MINUTE_MS],
  ] as const)("finds %s", (_, nowMs, direction, changeMs) => {
    expect(nextMinuteChangeMs(anchorMs, nowMs, direction)).toBe(changeMs);
  });
});
