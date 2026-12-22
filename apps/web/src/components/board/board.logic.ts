import { resolveProviderSlashCommandsForCwd } from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  sortInboxThreadsByReturn,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import { effectiveSnoozed, isIndefiniteSnooze } from "@t3tools/client-runtime/state/thread-settled";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { ServerProvider } from "@t3tools/contracts";

import { threadHasStarted } from "../../lib/chatThreadActions";

/** The longest filter text the board's URL keeps, so the box and the cards agree. */
export const BOARD_QUERY_MAX_LENGTH = 200;

/** A note is kept whole in its thread's title, the only copy that reaches other devices. */
export const BOARD_NOTE_MAX_LENGTH = 512;

export const BOARD_COLUMNS = ["later", "snoozed", "working", "needs-action", "review"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

// A thread can still read as running while it waits on one of these.
const WAITING_ON_USER: ReadonlySet<ThreadListStatus> = new Set(["approval", "input", "request"]);

function firstValidTimestampMs(...candidates: ReadonlyArray<string | null | undefined>): number {
  for (const candidate of candidates) {
    if (candidate == null) continue;
    const parsed = Date.parse(candidate);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

/**
 * The sidebar's shelf order: a snooze (even one put on after settling, which clears snoozes),
 * then a settle, then whether the agent waits on the user, then whether it runs. A snooze with
 * no wake time is the user's own shelf, so it gets a column apart from the timed ones.
 */
export function resolveBoardColumn(
  thread: EnvironmentThreadShell,
  input: { readonly now: string; readonly configLoaded: boolean; readonly working: boolean },
): BoardColumn | null {
  if (input.configLoaded && effectiveSnoozed(thread, { now: input.now })) {
    return thread.snoozedUntil !== null && isIndefiniteSnooze(thread.snoozedUntil)
      ? "later"
      : "snoozed";
  }
  if (input.configLoaded && thread.settledOverride === "settled") return null;
  const status = resolveThreadListStatus(thread);
  if (WAITING_ON_USER.has(status)) return "needs-action";
  if (input.working) return "working";
  return status === "limited" ||
    threadRunFailed(thread) ||
    threadPlanReady(thread) ||
    threadNotStarted(thread)
    ? "needs-action"
    : "review";
}

export function threadRunFailed(thread: EnvironmentThreadShell): boolean {
  return resolveThreadListStatus(thread) === "failed" || thread.latestRun?.status === "failed";
}

export function threadPlanReady(thread: EnvironmentThreadShell): boolean {
  return thread.interactionMode === "plan" && thread.hasActionableProposedPlan;
}

/** A note saved for later: a thread nobody has sent a message in yet. */
export function threadNotStarted(thread: EnvironmentThreadShell): boolean {
  return thread.latestUserMessageAt === null && !threadHasStarted(thread);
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
    later: [],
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
    // Newest first, so a note just saved shows at the top.
    later: columns.later.toSorted(
      (left, right) =>
        firstValidTimestampMs(right.snoozedAt) - firstValidTimestampMs(left.snoozedAt),
    ),
    snoozed: columns.snoozed.toSorted(
      (left, right) =>
        firstValidTimestampMs(left.snoozedUntil) - firstValidTimestampMs(right.snoozedUntil),
    ),
    working: sortWorkingThreadsBySend(columns.working),
    "needs-action": sortInboxThreadsByReturn(columns["needs-action"], input.returnedAt),
    review: sortInboxThreadsByReturn(columns.review, input.returnedAt),
  };
}

/** Where a thread started from the board goes, or why none can start. */
export type BoardStartTarget<Project> =
  | { readonly _tag: "ready"; readonly project: Project }
  /** This client may not start threads in the project. */
  | { readonly _tag: "forbidden"; readonly project: Project }
  /** The project's machine is not connected, so a message sent now would not arrive. */
  | { readonly _tag: "offline"; readonly project: Project }
  /** The board is filtered to a project that is not here, or that takes no new threads. */
  | { readonly _tag: "unavailable" }
  | { readonly _tag: "no-project" };

/** A start target's project as the board's boxes need it. */
export interface BoardStartProject {
  readonly key: string;
  readonly label: string;
}

export function resolveBoardStartTarget<Project>(input: {
  /** The pickable members of the filtered project; null while the filter names nothing here. */
  readonly filteredProjects: readonly Project[] | null;
  readonly filtered: boolean;
  /** Without a filter: the default project, then the same project on other machines. */
  readonly defaultProjects: readonly Project[];
  /** Set while there is text typed for one project, which must not go to any other. */
  readonly isTypedFor?: ((project: Project) => boolean) | undefined;
  /** This client holds the permission now. */
  readonly canStartIn: (project: Project) => boolean;
  /** The machine answered without the permission. Not knowing yet, as while offline, is no refusal. */
  readonly isRefused: (project: Project) => boolean;
  readonly isConnected: (project: Project) => boolean;
}): BoardStartTarget<Project> {
  // A filter the client cannot resolve must not send the message to some other project.
  if (input.filtered && (input.filteredProjects === null || input.filteredProjects.length === 0)) {
    return { _tag: "unavailable" };
  }
  const offered = input.filteredProjects ?? input.defaultProjects;
  const candidates = input.isTypedFor === undefined ? offered : offered.filter(input.isTypedFor);
  if (candidates.length === 0 && offered.length > 0) return { _tag: "unavailable" };
  const usable = (candidate: Project) =>
    input.canStartIn(candidate) && input.isConnected(candidate);
  const project =
    candidates.find(usable) ??
    candidates.find((candidate) => !input.isRefused(candidate)) ??
    candidates[0];
  if (project === undefined) return { _tag: "no-project" };
  if (input.isRefused(project)) return { _tag: "forbidden", project };
  return { _tag: usable(project) ? "ready" : "offline", project };
}

/** Whether the thread's provider advertises `/compact` for this thread's workspace. */
export function threadSupportsCompaction(input: {
  readonly thread: Pick<EnvironmentThreadShell, "modelSelection" | "worktreePath">;
  readonly project: Pick<EnvironmentProject, "workspaceRoot"> | null;
  readonly providers: ReadonlyArray<ServerProvider>;
}): boolean {
  const cwd = input.thread.worktreePath ?? input.project?.workspaceRoot ?? null;
  const provider = input.providers.find(
    (candidate) => candidate.instanceId === input.thread.modelSelection.instanceId,
  );
  return (
    provider !== undefined &&
    provider.enabled &&
    provider.availability !== "unavailable" &&
    resolveProviderSlashCommandsForCwd(provider, cwd).some((command) => command.name === "compact")
  );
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
