import {
  IDLE_HANDOFF_TEXT,
  isCompactionCommandMessage,
  isIdleHandoffPrompt,
  isListedThreadLineage,
  isOrchestrationV2WorkActive,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ServerSettings,
} from "@t3tools/contracts";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

/** How long a thread sits idle before it hands off when its prompt cache lifetime is unknown. */
const IDLE_HANDOFF_AFTER_MS = 60 * 60_000;
// Start this long before the cache expires: enough for the session to resume
// and send the handoff while the cache is still warm.
const LEAD_MS = 2 * 60_000;
// The run's end also queues a delegated child's result and messages the provider never read. Those
// belong to this session, so a handoff by size waits for them and then checks the thread again.
const SIZE_HANDOFF_DELAY_MS = 10_000;

const HANDOFF_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);

/**
 * The latest run of the thread's own conversation: started runs, skipping a schedule's side
 * conversations, which run in their own session and say nothing about the thread's cache.
 */
export function latestOwnRun<
  R extends Pick<
    OrchestrationV2Run,
    "ordinal" | "status" | "startedAt" | "freshContext" | "freshAfterIdleHandoff" | "userMessageId"
  >,
>(
  runs: ReadonlyArray<R>,
  messages: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["messages"][number], "id" | "scheduledTaskId">
  >,
): R | undefined {
  let latest: R | undefined;
  for (const run of runs) {
    // A removed or steered queued message leaves a cancelled run that never started.
    if (run.status === "cancelled" && run.startedAt === null) continue;
    if (isSideConversationRun(run, messages)) continue;
    if (latest === undefined || run.ordinal > latest.ordinal) latest = run;
  }
  return latest;
}

/** A schedule's fresh run, which runs in a side conversation rather than the thread's own. */
function isSideConversationRun<
  R extends Pick<OrchestrationV2Run, "freshContext" | "freshAfterIdleHandoff" | "userMessageId">,
>(
  run: R,
  messages: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["messages"][number], "id" | "scheduledTaskId">
  >,
): boolean {
  return (
    run.freshContext === true &&
    run.freshAfterIdleHandoff === undefined &&
    messages.find((message) => message.id === run.userMessageId)?.scheduledTaskId !== undefined
  );
}

export type IdleHandoffRecords = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "messages"
  | "providerThreads"
  | "providerTurns"
  | "runtimeRequests"
  | "turnItems"
  | "contextTransfers"
>;

/**
 * When a Claude or Codex thread should send `$handoff`, or null. One whose context reached
 * `handoffAtContextTokens` is due right after its turn. With `handoffIdleThreads`, Claude's hour-long cache
 * ends the window, so the handoff reads it cached; Codex reports no lifetime and a five-minute
 * cache is too short to act on, so those hand off an hour after the last run completed.
 */
export function idleHandoffWindow(
  {
    thread,
    runs,
    messages,
    providerThreads,
    providerTurns,
    runtimeRequests,
    turnItems,
    contextTransfers,
  }: IdleHandoffRecords,
  nowMs: number,
  settings: Pick<ServerSettings, "handoffIdleThreads" | "handoffAtContextTokens">,
): {
  readonly reason: "idle" | "contextTokens";
  readonly runId: (typeof runs)[number]["id"];
  readonly startMs: number;
  readonly endMs: number;
} | null {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
  if (thread.settledAt !== null || thread.settledOverride === "settled") return null;
  if (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
    return null;
  if (!isListedThreadLineage(thread.lineage)) return null;
  const latestRun = latestOwnRun(runs, messages);
  if (latestRun?.status !== "completed" || latestRun.completedAt === null) return null;
  const message = messages.find((candidate) => candidate.id === latestRun.userMessageId);
  // Never hand off a handoff, so one idle spell hands off at most once.
  if (message === undefined || message.role !== "user" || isIdleHandoffPrompt(message)) return null;
  if (
    runtimeRequests.some((request) => request.status === "pending") ||
    // A pending merge-back belongs to the user's next message.
    contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.targetThreadId === thread.id &&
        transfer.status === "pending",
    ) ||
    // Background work reports into the next turn; the fresh session would never see it. A
    // delegated child's result arrives later as its own message, so it does not count.
    derivePendingBackgroundWork({
      latestRun,
      runs,
      providerThreads,
      turnItems: turnItems.filter(
        (item) => item.type !== "subagent" || item.origin !== "app_owned",
      ),
      activeProviderThreadId: thread.activeProviderThreadId,
    }).length > 0
  )
    return null;
  const providerThread = providerThreads.find(
    (candidate) => candidate.id === thread.activeProviderThreadId,
  );
  // The thread's current selection receives the handoff, so it must still be this session.
  if (
    providerThread === undefined ||
    !HANDOFF_DRIVERS.has(providerThread.driver) ||
    providerThread.id !== latestRun.providerThreadId ||
    providerThread.providerInstanceId !== thread.providerInstanceId ||
    latestRun.providerInstanceId !== thread.providerInstanceId
  )
    return null;
  const usage = providerTurns
    .filter(
      (turn) =>
        turn.providerThreadId === providerThread.id &&
        turn.tokenUsage !== undefined &&
        // A row moved to a new native session keeps the old session's turns, whose cache is gone.
        (turn.nativeThreadRef === undefined ||
          turn.nativeThreadRef.nativeId === providerThread.nativeThreadRef?.nativeId),
    )
    .map((turn) => turn.tokenUsage!)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
  if (
    settings.handoffAtContextTokens !== null &&
    (usage?.usedTokens ?? 0) >= settings.handoffAtContextTokens &&
    // The provider may still report the context from before the compaction.
    !isCompactionCommandMessage(message) &&
    // Someone who just ran the skill has the note already; a second run would only read it all again.
    message.text.trim().split(/\s/u)[0] !== IDLE_HANDOFF_TEXT &&
    // This thread is still at work while a delegated child runs, so the child's result comes first.
    !turnItems.some(
      (item) =>
        item.type === "subagent" &&
        item.origin === "app_owned" &&
        isOrchestrationV2WorkActive(item.status),
    )
  )
    return {
      reason: "contextTokens",
      runId: latestRun.id,
      startMs: DateTime.toEpochMillis(latestRun.completedAt) + SIZE_HANDOFF_DELAY_MS,
      endMs: Number.POSITIVE_INFINITY,
    };
  if (!settings.handoffIdleThreads) return null;
  const expiresMs =
    usage?.promptCacheExpiresAt === undefined ? Number.NaN : Date.parse(usage.promptCacheExpiresAt);
  if (
    providerThread.driver === "claudeAgent" &&
    (usage?.promptCacheTtlMs ?? 0) >= IDLE_HANDOFF_AFTER_MS &&
    Number.isFinite(expiresMs)
  ) {
    // After expiry the handoff would re-read the whole conversation uncached.
    if (nowMs >= expiresMs) return null;
    return { reason: "idle", runId: latestRun.id, startMs: expiresMs - LEAD_MS, endMs: expiresMs };
  }
  return {
    reason: "idle",
    runId: latestRun.id,
    startMs: DateTime.toEpochMillis(latestRun.completedAt) + IDLE_HANDOFF_AFTER_MS,
    endMs: Number.POSITIVE_INFINITY,
  };
}

/**
 * The idle handoff whose reply `run`'s prompt carries. The thread's own latest fresh start decides,
 * so a session that /clear started carries none. That start's note stays until a run of the thread's
 * own conversation completes, on any provider, so a provider switch keeps it until then.
 */
export function idleHandoffNoteSource<
  R extends Pick<
    OrchestrationV2Run,
    "ordinal" | "status" | "startedAt" | "freshContext" | "freshAfterIdleHandoff" | "userMessageId"
  >,
>(
  runs: ReadonlyArray<R>,
  messages: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["messages"][number], "id" | "scheduledTaskId">
  >,
  run: R,
): OrchestrationV2Run["freshAfterIdleHandoff"] {
  if (isSideConversationRun(run, messages)) return undefined;
  let sessionStart: R | undefined;
  for (const candidate of runs) {
    if (
      candidate.ordinal > run.ordinal ||
      candidate.freshContext !== true ||
      candidate.status === "queued" ||
      (candidate.status === "cancelled" && candidate.startedAt === null) ||
      isSideConversationRun(candidate, messages)
    )
      continue;
    if (sessionStart === undefined || candidate.ordinal > sessionStart.ordinal)
      sessionStart = candidate;
  }
  if (sessionStart === undefined) return undefined;
  const start = sessionStart;
  const delivered = runs.some(
    (candidate) =>
      candidate.ordinal >= start.ordinal &&
      candidate.ordinal < run.ordinal &&
      candidate.status === "completed" &&
      !isSideConversationRun(candidate, messages),
  );
  return delivered ? undefined : start.freshAfterIdleHandoff;
}

/**
 * What the fresh session after an idle handoff is told: the handoff turn's final reply, which the
 * handoff skill writes to name the resume note and the next step. Null when it gave no reply.
 */
export function idleHandoffNote(
  handoffRunItems: ReadonlyArray<OrchestrationV2TurnItem>,
  handoffRun: Pick<OrchestrationV2Run, "userMessageId">,
): string | null {
  const prompt = handoffRunItems.find(
    (item) => item.type === "user_message" && item.messageId === handoffRun.userMessageId,
  );
  if (prompt?.type !== "user_message" || !isIdleHandoffPrompt(prompt)) return null;
  const reply = handoffRunItems.findLast(
    (item) =>
      item.type === "assistant_message" &&
      item.delivery !== "async" &&
      item.phase !== "commentary" &&
      item.text.trim() !== "",
  );
  if (reply?.type !== "assistant_message") return null;
  return [
    "T3 Code cleared this thread's conversation to save tokens. Before clearing, the previous session ran the handoff skill and replied:",
    "",
    reply.text.trim(),
    "",
    "Earlier messages are not in this session. Continue from that handoff, reading the resume note it names before you act.",
  ].join("\n");
}
