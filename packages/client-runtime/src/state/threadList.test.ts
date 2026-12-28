import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { partitionThreadList } from "./threadList.ts";
import { INDEFINITE_SNOOZE_UNTIL } from "./threadSettled.ts";

function shell(id: string, snoozedUntil: string | null): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("project-a"),
    title: id,
    updatedAt: "2026-04-10T00:00:00.000Z",
    archivedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    snoozedUntil,
  };
  return thread as EnvironmentThreadShell;
}

describe("partitionThreadList", () => {
  it("orders snoozed threads by wake time, missing or invalid wakes first, ties in input order", () => {
    const partition = partitionThreadList({
      threads: [
        shell("late", "2026-04-12T09:00:00.000Z"),
        shell("tie-a", "2026-04-11T09:00:00.000Z"),
        shell("invalid", "not a date"),
        shell("early", "2026-04-10T13:00:00.000Z"),
        shell("tie-b", "2026-04-11T09:00:00.000Z"),
        shell("missing", null),
      ],
      now: "2026-04-10T12:00:00.000Z",
      overrideThread: (thread) => ({ section: "snoozed", thread }),
    });

    expect(partition.snoozedThreads.map((thread) => thread.id)).toEqual([
      "invalid",
      "missing",
      "early",
      "tie-a",
      "tie-b",
      "late",
    ]);
  });

  it("lists snoozes with no wake time as Later, newest first, without taking them out of Snoozed", () => {
    const setAside = (id: string, snoozedAt: string, snoozedUntil = INDEFINITE_SNOOZE_UNTIL) => ({
      ...shell(id, snoozedUntil),
      snoozedAt,
    });
    const partition = partitionThreadList({
      threads: [
        setAside("later-old", "2026-06-01T01:00:00.000Z"),
        setAside("timed", "2026-06-01T03:00:00.000Z", "2026-06-03T00:00:00.000Z"),
        setAside("later-new", "2026-06-01T02:00:00.000Z"),
      ],
      now: "2026-06-02T00:00:00.000Z",
    });
    expect(partition.laterThreads.map((thread) => thread.id)).toEqual(["later-new", "later-old"]);
    expect(partition.snoozedThreads.map((thread) => thread.id)).toEqual([
      "timed",
      "later-old",
      "later-new",
    ]);
    expect(partition.nextSnoozeWakeAt).toBe("2026-06-03T00:00:00.000Z");
  });
});
