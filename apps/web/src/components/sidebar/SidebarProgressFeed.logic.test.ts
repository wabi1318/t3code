import { describe, expect, it } from "vite-plus/test";

import {
  MAX_SIDEBAR_PROGRESS_FEED_ITEMS,
  MAX_SIDEBAR_PROGRESS_FEED_STEPS,
  parseSidebarProgressFeed,
  resolveSidebarProgressFeedPath,
} from "./SidebarProgressFeed.logic";

const steps = ["Inspect", "Open PR", "Review", "Merge"];

function item(overrides: Record<string, unknown> = {}) {
  return {
    id: "feature/example",
    title: "#35 example",
    step: 1,
    state: "working",
    ...overrides,
  };
}

describe("sidebar progress feed", () => {
  it("reads a valid feed into the display shape", () => {
    expect(
      parseSidebarProgressFeed({
        steps,
        items: [
          item({
            url: "https://github.com/owner/repo/pull/35",
            detail: "Checks are running",
            since: "2026-12-23T07:06:00.000Z",
          }),
        ],
      }),
    ).toEqual({
      steps,
      items: [
        {
          id: "feature/example",
          title: "#35 example",
          step: 1,
          state: "working",
          url: "https://github.com/owner/repo/pull/35",
          detail: "Checks are running",
          since: "2026-12-23T07:06:00.000Z",
        },
      ],
    });
  });

  it("drops malformed items and keeps the rest", () => {
    const feed = parseSidebarProgressFeed({
      steps,
      items: [
        item({ id: "valid" }),
        item({ id: "no-title", title: undefined }),
        item({ id: "bad-state", state: "waiting" }),
        item({ id: "bad-step", step: 1.5 }),
        item({ id: "bad-url", url: 42 }),
        "not an item",
        item({ id: "also-valid", state: "done" }),
      ],
    });
    expect(feed?.items.map((entry) => entry.id)).toEqual(["valid", "also-valid"]);
  });

  it("only keeps http and https item URLs usable", () => {
    const feed = parseSidebarProgressFeed({
      steps,
      items: [
        item({ id: "http", url: "http://example.test/progress" }),
        item({ id: "https", url: "https://example.test/progress" }),
        item({ id: "javascript", url: "javascript:alert(1)" }),
        item({ id: "file", url: "file:///tmp/progress.json" }),
        item({ id: "data", url: "data:text/plain,hello" }),
        item({ id: "relative", url: "/progress.json" }),
      ],
    });
    expect(feed?.items.filter((entry) => entry.url !== null).map((entry) => entry.url)).toEqual([
      "http://example.test/progress",
      "https://example.test/progress",
    ]);
  });

  it("clamps steps into the steps range", () => {
    const feed = parseSidebarProgressFeed({
      steps,
      items: [item({ id: "high", step: 99 }), item({ id: "negative", step: -2 })],
    });
    expect(feed?.items.find((entry) => entry.id === "high")?.step).toBe(steps.length - 1);
    expect(feed?.items.find((entry) => entry.id === "negative")?.step).toBe(0);
  });

  it("orders by state, keeping feed order within a state", () => {
    const feed = parseSidebarProgressFeed({
      steps,
      items: [
        item({ id: "working-1", state: "working" }),
        item({ id: "done-1", state: "done" }),
        item({ id: "you-1", state: "you" }),
        item({ id: "stopped-1", state: "stopped" }),
        item({ id: "working-2", state: "working" }),
        item({ id: "you-2", state: "you" }),
        item({ id: "stopped-2", state: "stopped" }),
        item({ id: "done-2", state: "done" }),
      ],
    });
    expect(feed?.items.map((entry) => entry.id)).toEqual([
      "stopped-1",
      "stopped-2",
      "you-1",
      "you-2",
      "working-1",
      "working-2",
      "done-1",
      "done-2",
    ]);
  });

  it("fails the whole feed when its shape is wrong", () => {
    expect(parseSidebarProgressFeed(null)).toBeNull();
    expect(parseSidebarProgressFeed({ steps: [], items: [] })).toBeNull();
    expect(parseSidebarProgressFeed({ steps: "Inspect", items: [] })).toBeNull();
    expect(parseSidebarProgressFeed({ steps, items: {} })).toBeNull();
    expect(parseSidebarProgressFeed({ steps })).toBeNull();
    expect(
      parseSidebarProgressFeed({
        steps: Array.from({ length: MAX_SIDEBAR_PROGRESS_FEED_STEPS + 1 }, (_, index) =>
          String(index),
        ),
        items: [],
      }),
    ).toBeNull();
  });

  it("keeps the first item for each id", () => {
    const feed = parseSidebarProgressFeed({
      steps,
      items: [
        item({ id: "duplicate", title: "first", state: "working" }),
        item({ id: "duplicate", title: "second", state: "done" }),
        item({ id: "kept", title: "kept", state: "you" }),
      ],
    });
    expect(feed?.items.map((entry) => entry.id)).toEqual(["kept", "duplicate"]);
    expect(feed?.items.find((entry) => entry.id === "duplicate")?.title).toBe("first");
  });

  it("caps items and keeps higher-priority states", () => {
    const items = [
      ...Array.from({ length: MAX_SIDEBAR_PROGRESS_FEED_ITEMS }, (_, index) =>
        item({ id: `done-${index}`, state: "done" }),
      ),
      item({ id: "stopped-last", state: "stopped" }),
    ];
    const feed = parseSidebarProgressFeed({ steps, items });
    expect(feed?.items).toHaveLength(MAX_SIDEBAR_PROGRESS_FEED_ITEMS);
    expect(feed?.items[0]?.id).toBe("stopped-last");
    expect(feed?.items.at(-1)?.id).toBe("done-198");
  });

  it("accepts only ~/ and absolute feed paths", () => {
    expect(resolveSidebarProgressFeedPath("")).toBeNull();
    expect(resolveSidebarProgressFeedPath("  ")).toBeNull();
    expect(resolveSidebarProgressFeedPath("progress.json")).toBeNull();
    expect(resolveSidebarProgressFeedPath("./progress.json")).toBeNull();
    expect(resolveSidebarProgressFeedPath("~/progress.json")).toBe("~/progress.json");
    expect(resolveSidebarProgressFeedPath("  /tmp/progress.json  ")).toBe("/tmp/progress.json");
    expect(resolveSidebarProgressFeedPath("C:\\progress.json")).toBe("C:\\progress.json");
  });
});
