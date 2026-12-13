import {
  CommandId,
  IDLE_HANDOFF_TEXT,
  MessageId,
  resolveProjectProviderInstanceEnabled,
  type OrchestrationV2AppThread,
  type RunId,
  type ServerProviderSkill,
  type ServerSettings as ServerSettingsValue,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { applyThreadToolOverrides, isSkillDisabled } from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { idleHandoffWindow, latestOwnRun } from "./IdleHandoff.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";

const HANDOFF_SKILL = IDLE_HANDOFF_TEXT.slice(1);
// Enough to reach the latest run that started past a few queued messages removed before starting;
// a read past a schedule's side conversations widens by this factor.
const RECENT_RUNS = 4;
const RECENT_RUNS_GROWTH = 4;

// A skill only agents may invoke is no command: Claude would get `$handoff` as plain text.
const offersHandoffSkill = (skills: ReadonlyArray<ServerProviderSkill>) =>
  skills.some(
    (skill) => skill.name === HANDOFF_SKILL && skill.enabled && skill.userInvocable !== false,
  );

/**
 * With `handoffIdleThreads` or `handoffAtContextTokens`, sends `$handoff` when `idleHandoffWindow`
 * opens on a thread whose provider offers the skill; the send after it starts fresh
 * (`idleHandoffRunToClear`). Timers live in memory, so a server restart skips handoffs that were
 * still waiting.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projectService = yield* ProjectService.ProjectService;

  // Without the skill `$handoff` is plain text: its reply names no note, and the clear after it
  // would drop the conversation for nothing. The thread's own workspace list decides, scanned when
  // missing; the server's list belongs to another folder.
  const canHandOff = Effect.fn("IdleHandoffService.canHandOff")(function* (
    current: ServerSettingsValue,
    thread: Pick<
      OrchestrationV2AppThread,
      "projectId" | "providerInstanceId" | "worktreePath" | "toolOverrides"
    >,
  ) {
    // The project or the thread can turn the skill off for its sessions.
    const { disabledSkills } = applyThreadToolOverrides(
      resolveProjectSettings(current, thread.projectId).settings,
      thread.toolOverrides,
    );
    if (isSkillDisabled(disabledSkills, HANDOFF_SKILL)) return false;
    const cwd =
      thread.worktreePath ??
      Option.getOrUndefined(yield* projects.get(thread.projectId))?.workspaceRoot;
    if (cwd === undefined) return false;
    const scanCwd = yield* projectService.workspaceScanDirectory(cwd);
    const providers = yield* registry.refreshWorkspaceSnapshot({
      instanceId: thread.providerInstanceId,
      cwd,
      scanCwd,
    });
    const provider = providers.find(
      (candidate) => candidate.instanceId === thread.providerInstanceId,
    );
    const workspace = provider?.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
    return workspace !== undefined && offersHandoffSkill(workspace.skills);
  });

  const handOffWhenDue = Effect.fn("IdleHandoffService.handOffWhenDue")(
    function* (threadId: ThreadId, completedRunId: RunId) {
      let runId = completedRunId;
      // Loops after the wait or a retarget: the thread may have moved on.
      while (true) {
        const current = yield* settings.getSettings;
        if (!current.handoffIdleThreads && current.handoffAtContextTokens === null) return;
        const thread = yield* projections.getThread(threadId);
        if (
          !resolveProjectProviderInstanceEnabled(
            current,
            thread.projectId,
            thread.providerInstanceId,
          )
        )
          return;
        const activeProviderThreadIds =
          thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId];
        const readRecords = Effect.fn("IdleHandoffService.readRecords")(function* (
          recentRuns: number,
        ) {
          const loaded = yield* projections.getThreadRecords(
            threadId,
            [
              "runs",
              "messages",
              "providerThreads",
              "providerTurns",
              "runtimeRequests",
              "turnItems",
              "contextTransfers",
            ],
            {
              messageRunIds: [runId],
              turnItemStatuses: ["pending", "running", "waiting"],
              // Queued and active runs, rolled-back runs whose items it ignores, and the latest by
              // ordinal: a queued message removed before starting leaves a later cancelled run.
              runStatuses: ["queued", "preparing", "starting", "running", "rolled_back"],
              latestRunLimit: recentRuns,
              // Without an active provider thread there is no session to hand off.
              providerThreadIds: activeProviderThreadIds,
              providerTurnThreadIds: activeProviderThreadIds,
              latestProviderTurnUsageOnly: true,
              runtimeRequestStatuses: ["pending"],
              contextTransferStatuses: ["pending"],
            },
          );
          // The prompts of the recent runs tell a schedule's side conversation from the thread's own.
          const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
            messageRunIds: loaded.runs.map((run) => run.id),
            messageRoles: ["user"],
          });
          return { ...loaded, messages };
        });
        // The read widens past side conversations until the thread's own latest run is in it.
        let recentRuns = RECENT_RUNS;
        let records = yield* readRecords(recentRuns);
        while (
          latestOwnRun(records.runs, records.messages) === undefined &&
          records.runs.length >= recentRuns
        ) {
          recentRuns *= RECENT_RUNS_GROWTH;
          records = yield* readRecords(recentRuns);
        }
        const latestRun = latestOwnRun(records.runs, records.messages);
        // A late update for an earlier run replaced the latest run's timer, so take it over.
        if (latestRun?.status === "completed" && latestRun.id !== runId) {
          runId = latestRun.id;
          continue;
        }
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        // One handoff by size per session: one that was kept, stopped or failed stays over the
        // limit, so another would follow every turn.
        const session = records.providerThreads.find(
          ({ id }) => id === records.thread.activeProviderThreadId,
        );
        const sizeHandoffMessageId = MessageId.make(
          `context-handoff:${threadId}:${session?.nativeThreadRef?.nativeId ?? session?.id}`,
        );
        let window = idleHandoffWindow(records, nowMs, current);
        if (window?.reason === "contextTokens") {
          const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
            messageIds: [sizeHandoffMessageId],
          });
          if (messages.length > 0)
            window = idleHandoffWindow(records, nowMs, {
              ...current,
              handoffAtContextTokens: null,
            });
        }
        if (window?.runId !== runId) return;
        if (nowMs < window.startMs) {
          yield* Effect.sleep(Duration.millis(window.startMs - nowMs));
          continue;
        }
        if (!(yield* canHandOff(current, records.thread))) return;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          // One handoff per completed run, even across duplicate events.
          commandId: CommandId.make(`server:idle-handoff:${threadId}:${runId}`),
          messageId:
            window.reason === "contextTokens"
              ? sizeHandoffMessageId
              : MessageId.make(`idle-handoff:${threadId}:${runId}`),
          threadId,
          text: IDLE_HANDOFF_TEXT,
          attachments: [],
          createdBy: "agent",
          creationSource: "server",
          idleHandoffOfRunId: runId,
          dispatchMode: { type: "start_immediately" },
        });
        return;
      }
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) => Effect.logWarning("idle handoff skipped", { threadId, cause })),
      ),
  );

  const start = Effect.fn("IdleHandoffService.start")(function* () {
    // Keyed by thread: a newer completed run replaces the waiting timer.
    const timers = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? FiberMap.run(timers, event.threadId, handOffWhenDue(event.threadId, event.payload.id))
          : Effect.void,
      ),
    );
  });
  return { start };
});
