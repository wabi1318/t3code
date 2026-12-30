import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { adjacentPanelSurface, surfaceShortcutActionForKey } from "./RightPanelTabs";

function shortcutEvent(
  key: string,
  overrides: Partial<Parameters<typeof surfaceShortcutActionForKey>[1]> = {},
): Parameters<typeof surfaceShortcutActionForKey>[1] {
  return {
    key,
    altKey: false,
    ctrlKey: false,
    defaultPrevented: false,
    isComposing: false,
    metaKey: false,
    ...overrides,
  };
}

describe("surface shortcuts", () => {
  const actions = [
    { shortcut: "B", available: true, label: "Browser" },
    { shortcut: "D", available: false, label: "Diff" },
    { shortcut: "T", available: true, label: "Terminal" },
    { shortcut: "M", available: true, label: "Device" },
  ] as const;

  it("falls back to the physical key when the layout types a non-Latin letter or mark", () => {
    // Ukrainian layout: the B key types "и".
    expect(surfaceShortcutActionForKey(actions, shortcutEvent("\u0438", { code: "KeyB" }))).toBe(
      actions[0],
    );
    // Greek layout: the B key types "β".
    expect(surfaceShortcutActionForKey(actions, shortcutEvent("\u03b2", { code: "KeyB" }))).toBe(
      actions[0],
    );
    // Thai layout: the B key types the vowel sign "\u0e34", a combining mark.
    expect(surfaceShortcutActionForKey(actions, shortcutEvent("\u0e34", { code: "KeyB" }))).toBe(
      actions[0],
    );
    // Arabic (101) layout: the B key types lam alef "\u0644\u0627", two code points.
    expect(
      surfaceShortcutActionForKey(actions, shortcutEvent("\u0644\u0627", { code: "KeyB" })),
    ).toBe(actions[0]);
    // Ukrainian layout: the D key types "\u0432", but the Diff surface is unavailable.
    expect(
      surfaceShortcutActionForKey(actions, shortcutEvent("\u0432", { code: "KeyD" })),
    ).toBeNull();
  });
});

describe("panel tab navigation", () => {
  it("moves across every panel surface and wraps in both directions", () => {
    const surfaces = [
      { kind: "thread", id: "thread:a", threadId: ThreadId.make("a") },
      { kind: "diff", id: "diff" },
      { kind: "thread", id: "thread:b", threadId: ThreadId.make("b") },
    ] as const;
    expect(adjacentPanelSurface(surfaces, "thread:a", 1)).toBe(surfaces[1]);
    expect(adjacentPanelSurface(surfaces, "thread:a", -1)).toBe(surfaces[2]);
    expect(adjacentPanelSurface(surfaces, "thread:b", 1)).toBe(surfaces[0]);
    expect(adjacentPanelSurface(surfaces, "thread:b", -1)).toBe(surfaces[1]);
    expect(adjacentPanelSurface(surfaces, "diff", 1)).toBe(surfaces[2]);
    expect(adjacentPanelSurface(surfaces.slice(0, 1), "thread:a", 1)).toBeUndefined();
  });
});
