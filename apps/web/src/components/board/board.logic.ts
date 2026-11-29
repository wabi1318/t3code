import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  sortInboxThreadsByReturn,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";

import {
  firstValidTimestampMs,
  resolveSidebarThreadStatus,
  type SidebarThreadStatus,
} from "../Sidebar.logic";

export const BOARD_COLUMNS = ["snoozed", "working", "needs-action", "review"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

// A thread can still read as running while it waits on one of these.
const WAITING_ON_USER: ReadonlySet<SidebarThreadStatus> = new Set(["approval", "input", "request"]);

/**
 * Follows the sidebar's shelf order: a snooze or a settle decides first, then whether the
 * agent waits on the user, then whether it runs. Settled threads leave the board.
 */
export function resolveBoardColumn(
  thread: EnvironmentThreadShell,
  input: { readonly now: string; readonly configLoaded: boolean; readonly working: boolean },
): BoardColumn | null {
  if (input.configLoaded && effectiveSnoozed(thread, { now: input.now })) return "snoozed";
  if (input.configLoaded && thread.settledOverride === "settled") return null;
  const status = resolveSidebarThreadStatus(thread);
  if (WAITING_ON_USER.has(status)) return "needs-action";
  if (input.working) return "working";
  return status === "limited" || threadRunFailed(thread) || threadPlanReady(thread)
    ? "needs-action"
    : "review";
}

export function threadRunFailed(thread: EnvironmentThreadShell): boolean {
  return resolveSidebarThreadStatus(thread) === "failed" || thread.latestRun?.status === "failed";
}

export function threadPlanReady(thread: EnvironmentThreadShell): boolean {
  return thread.interactionMode === "plan" && thread.hasActionableProposedPlan;
}

export function partitionBoardThreads(
  threads: readonly EnvironmentThreadShell[],
  input: {
    readonly now: string;
    readonly configLoaded: (thread: EnvironmentThreadShell) => boolean;
    readonly isWorking: (thread: EnvironmentThreadShell) => boolean;
    readonly returnedAt: (thread: EnvironmentThreadShell) => number | undefined;
  },
): Record<BoardColumn, EnvironmentThreadShell[]> {
  const columns: Record<BoardColumn, EnvironmentThreadShell[]> = {
    snoozed: [],
    working: [],
    "needs-action": [],
    review: [],
  };
  for (const thread of threads) {
    const column = resolveBoardColumn(thread, {
      now: input.now,
      configLoaded: input.configLoaded(thread),
      working: input.isWorking(thread),
    });
    if (column !== null) columns[column].push(thread);
  }
  return {
    snoozed: columns.snoozed.toSorted(
      (left, right) =>
        firstValidTimestampMs(left.snoozedUntil) - firstValidTimestampMs(right.snoozedUntil),
    ),
    working: sortWorkingThreadsBySend(columns.working),
    "needs-action": sortInboxThreadsByReturn(columns["needs-action"], input.returnedAt),
    review: sortInboxThreadsByReturn(columns.review, input.returnedAt),
  };
}

export function matchesBoardQuery(
  thread: Pick<EnvironmentThreadShell, "title" | "branch">,
  query: string,
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (needle === "") return true;
  return (
    thread.title.toLocaleLowerCase().includes(needle) ||
    (thread.branch?.toLocaleLowerCase().includes(needle) ?? false)
  );
}
