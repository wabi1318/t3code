import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import { resolveBoardColumn, type BoardColumn } from "./board.logic";

const NOW = "2026-06-20T12:00:00.000Z";
const SNOOZED_AT = "2026-06-20T11:00:00.000Z";
const WAKE_AT = "2026-06-20T18:00:00.000Z";
const failedRuntime = {
  status: "failed" as const,
  activeRunId: null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: "boom",
  updatedAt: "2026-06-20T10:00:00.000Z",
};

describe("resolveBoardColumn", () => {
  it.each<{
    readonly name: string;
    readonly overrides: ThreadFixtureOverrides;
    readonly working: boolean;
    readonly column: BoardColumn | null;
  }>([
    { name: "a finished thread waits for review", overrides: {}, working: false, column: "review" },
    { name: "a running thread is working", overrides: {}, working: true, column: "working" },
    {
      name: "a pending approval needs action",
      overrides: { hasPendingApprovals: true },
      working: false,
      column: "needs-action",
    },
    {
      name: "a question for the user needs action",
      overrides: { hasPendingUserInput: true },
      working: false,
      column: "needs-action",
    },
    {
      name: "a guest request on a running thread needs action",
      overrides: { pendingGuestMessageCount: 1 },
      working: true,
      column: "needs-action",
    },
    {
      name: "a failed run needs action",
      overrides: { runtime: failedRuntime },
      working: false,
      column: "needs-action",
    },
    {
      name: "a ready plan needs action",
      overrides: { interactionMode: "plan", hasActionableProposedPlan: true },
      working: false,
      column: "needs-action",
    },
    {
      name: "a snooze outranks running work",
      overrides: { snoozedUntil: WAKE_AT, snoozedAt: SNOOZED_AT },
      working: true,
      column: "snoozed",
    },
    {
      name: "a settled thread leaves the board",
      overrides: { settledOverride: "settled" },
      working: false,
      column: null,
    },
  ])("$name", ({ overrides, working, column }) => {
    expect(
      resolveBoardColumn(makeThreadFixture(overrides), { now: NOW, configLoaded: true, working }),
    ).toBe(column);
  });

  it("ignores snoozes and settles until the environment's config loads", () => {
    const snoozed = makeThreadFixture({ snoozedUntil: WAKE_AT, snoozedAt: SNOOZED_AT });
    const settled = makeThreadFixture({ settledOverride: "settled" });

    expect(resolveBoardColumn(snoozed, { now: NOW, configLoaded: false, working: false })).toBe(
      "review",
    );
    expect(resolveBoardColumn(settled, { now: NOW, configLoaded: false, working: false })).toBe(
      "review",
    );
  });
});
