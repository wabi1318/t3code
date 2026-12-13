import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EventId,
  IDLE_HANDOFF_TEXT,
  MessageId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ScheduledTaskId,
  type ServerProvider,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as IdleCompactionService from "./IdleCompactionService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";

import { idleCompactionWindow, type IdleCompactionRecords } from "./IdleCompaction.ts";
import { idleHandoffNote, idleHandoffNoteSource, idleHandoffWindow } from "./IdleHandoff.ts";
import * as IdleHandoffService from "./IdleHandoffService.ts";

const NOW_MS = Date.parse("2026-10-19T12:00:00.000Z");
const MINUTE_MS = 60_000;
const SIZE_DELAY_MS = 10_000;
const at = (offset = 0) => DateTime.makeUnsafe(NOW_MS + offset);
const threadId = ThreadId.make("idle-thread");
const runId = RunId.make("run-1");
const instanceId = ProviderInstanceId.make("claudeAgent");
const providerThreadId = ProviderThreadId.make("provider-thread");
const modelSelection = { instanceId, model: "claude-opus-5-5" };

function records(
  usage: {
    readonly usedTokens?: number;
    readonly cacheExpiresInMs?: number;
    readonly cacheTtlMs?: number;
  } = {},
): { -readonly [Key in keyof IdleCompactionRecords]: IdleCompactionRecords[Key] } {
  const messageId = MessageId.make("message-1");
  const nodeId = NodeId.make("root-node");
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Idle thread",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: at(-MINUTE_MS),
      updatedAt: at(),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: at(),
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed",
        requestedAt: at(-MINUTE_MS),
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: "Explain this code",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: at(-MINUTE_MS),
        updatedAt: at(-MINUTE_MS),
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: nodeId,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        createdAt: at(-MINUTE_MS),
        updatedAt: at(),
      },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make("provider-turn-1"),
        providerThreadId,
        nodeId,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        tokenUsage: {
          usedTokens: usage.usedTokens ?? 250_000,
          ...(usage.cacheExpiresInMs === undefined
            ? {}
            : { promptCacheExpiresAt: DateTime.formatIso(at(usage.cacheExpiresInMs)) }),
          ...(usage.cacheTtlMs === undefined ? {} : { promptCacheTtlMs: usage.cacheTtlMs }),
          updatedAt: DateTime.formatIso(at()),
        },
      },
    ],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
  };
}

function idleHandoffMessage(
  message: IdleCompactionRecords["messages"][number],
): IdleCompactionRecords["messages"][number] {
  return { ...message, text: IDLE_HANDOFF_TEXT, createdBy: "agent", creationSource: "server" };
}

describe("idleCompactionWindow", () => {
  it("skips small contexts, unknown expiry, other providers, switched threads, compactions, and side chats", () => {
    const cache = { cacheExpiresInMs: 60 * MINUTE_MS };
    expect(idleCompactionWindow(records({ ...cache, usedTokens: 199_999 }), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records(), NOW_MS)).toBeNull();
    const codex = records(cache);
    codex.providerThreads = [
      { ...codex.providerThreads[0]!, driver: ProviderDriverKind.make("codex") },
    ];
    expect(idleCompactionWindow(codex, NOW_MS)).toBeNull();
    const switched = records(cache);
    switched.thread = { ...switched.thread, providerInstanceId: ProviderInstanceId.make("codex") };
    expect(idleCompactionWindow(switched, NOW_MS)).toBeNull();
    const compacted = records(cache);
    compacted.messages = [{ ...compacted.messages[0]!, text: "/compact" }];
    expect(idleCompactionWindow(compacted, NOW_MS)).toBeNull();
    // The send after an idle handoff starts a fresh session, so the old one is never read again.
    const handedOff = records(cache);
    handedOff.messages = [idleHandoffMessage(handedOff.messages[0]!)];
    expect(idleCompactionWindow(handedOff, NOW_MS)).toBeNull();
    const steered = records(cache);
    steered.runs = [
      ...steered.runs,
      {
        ...steered.runs[0]!,
        id: RunId.make("run-2"),
        ordinal: 2,
        userMessageId: MessageId.make("message-2"),
        status: "cancelled",
        startedAt: null,
      },
    ];
    expect(idleCompactionWindow(steered, NOW_MS)?.runId).toBe(runId);
    // A turn Claude itself reported as cancelled did run, so it stays the latest.
    steered.runs = steered.runs.map((run) => ({ ...run, startedAt: at(-MINUTE_MS) }));
    expect(idleCompactionWindow(steered, NOW_MS)).toBeNull();
    const archived = records(cache);
    archived.thread = { ...archived.thread, archivedAt: at() };
    expect(idleCompactionWindow(archived, NOW_MS)).toBeNull();
    const sideChat = records(cache);
    expect(idleCompactionWindow(sideChat, NOW_MS)).not.toBeNull();
    sideChat.thread = {
      ...sideChat.thread,
      lineage: { ...sideChat.thread.lineage, relationshipToParent: "fork", sideChat: true },
    };
    expect(idleCompactionWindow(sideChat, NOW_MS)).toBeNull();
  });
});

describe("IdleCompactionService", () => {
  it.effect.each([
    { mode: "onReturn", reads: 0 },
    { mode: "beforeCacheExpires", reads: 1 },
    { mode: "beforeCacheExpires", override: "off", reads: 0 },
    { mode: "beforeCacheExpires", projectDisabled: true, reads: 0 },
    { mode: "beforeCacheExpires", driver: "codex", instance: "codex", reads: 0 },
    { mode: "beforeCacheExpires", unconfigured: true, reads: 1 },
    { mode: "beforeCacheExpires", handoff: true, reads: 0 },
  ] as const)(
    "loads history only for eligible idle compaction: $mode/$override/$enabled/$projectDisabled/$instance/$unconfigured",
    (scenario) => {
      const test = {
        override: "default",
        enabled: true,
        projectDisabled: false,
        ...scenario,
      } as const;
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const selectedInstance = ProviderInstanceId.make(
          "instance" in test ? test.instance : "claudeAgent",
        );
        const driver = ProviderDriverKind.make("driver" in test ? test.driver : "claudeAgent");
        const base = records({ cacheExpiresInMs: 2 * MINUTE_MS });
        const data: OrchestrationV2ThreadProjection = {
          ...base,
          thread: {
            ...base.thread,
            providerInstanceId: selectedInstance,
            modelSelection: { ...base.thread.modelSelection, instanceId: selectedInstance },
          },
          runs: base.runs.map((run) => ({
            ...run,
            providerInstanceId: selectedInstance,
            modelSelection: { ...run.modelSelection, instanceId: selectedInstance },
          })),
          providerThreads: base.providerThreads.map((thread) => ({
            ...thread,
            driver,
            providerInstanceId: selectedInstance,
          })),
          attempts: [],
          nodes: [],
          subagents: [],
          providerSessions: [],
          plans: [],
          checkpointScopes: [],
          checkpoints: [],
          contextHandoffs: [],
          visibleTurnItems: [],
          updatedAt: at(),
        };
        let historyReads = 0;
        let dispatches = 0;
        const done = yield* Deferred.make<void>();
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (...args) => {
              end(...args);
              if (span.name === "IdleCompactionService.compactWhenDue")
                Deferred.doneUnsafe(done, Effect.void);
            };
            return span;
          },
        });
        const dependencies = Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.make({
              id: EventId.make("idle-completed"),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: at(),
              payload: data.runs[0]!,
            }),
            dispatch: () =>
              Effect.sync(() => {
                dispatches++;
                return { sequence: 1, storedEvents: [] };
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(data.thread),
            getThreadRecords: () =>
              Effect.sync(() => {
                historyReads++;
                return data;
              }),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              idleCompaction: test.mode,
              handoffIdleThreads: "handoff" in test,
              providerInstances:
                "unconfigured" in test
                  ? {}
                  : {
                      [selectedInstance]: {
                        driver,
                        enabled: test.enabled,
                        config: { idleCompaction: test.override },
                      },
                    },
              projectSettingsOverrides: test.projectDisabled
                ? {
                    [data.thread.projectId]: {
                      providerInstances: { [selectedInstance]: { enabled: false } },
                    },
                  }
                : {},
            }),
          }),
        );
        yield* Effect.gen(function* () {
          const service = yield* IdleCompactionService.make;
          yield* service.start();
          yield* Deferred.await(done);
        }).pipe(Effect.provide(dependencies), Effect.withTracer(tracer));
        expect(historyReads).toBe(test.reads);
        expect(dispatches).toBe(test.reads);
      });
    },
  );

  it.effect("keeps the latest run's compaction when an earlier run reports completed again", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const base = records({ cacheExpiresInMs: 10 * MINUTE_MS });
      const laterRunId = RunId.make("run-2");
      const laterMessageId = MessageId.make("message-2");
      const earlierRun = base.runs[0]!;
      const laterRun = {
        ...earlierRun,
        id: laterRunId,
        ordinal: 2,
        userMessageId: laterMessageId,
      };
      const cancelledRun = {
        ...earlierRun,
        id: RunId.make("run-3"),
        ordinal: 3,
        userMessageId: MessageId.make("message-3"),
        status: "cancelled" as const,
        startedAt: null,
      };
      const data: OrchestrationV2ThreadProjection = {
        ...base,
        runs: [earlierRun, laterRun, cancelledRun],
        messages: [
          ...base.messages,
          { ...base.messages[0]!, id: laterMessageId, runId: laterRunId, text: "Keep going" },
        ],
        providerThreads: [{ ...base.providerThreads[0]!, lastRunOrdinal: 2 }],
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [],
        plans: [],
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [],
        visibleTurnItems: [],
        updatedAt: at(),
      };
      const completed = (run: typeof earlierRun) => ({
        id: EventId.make(`completed-${run.id}`),
        type: "run.updated" as const,
        threadId,
        runId: run.id,
        occurredAt: at(),
        payload: run,
      });
      const dispatched: Array<string> = [];
      const streamDone = yield* Deferred.make<void>();
      const dependencies = Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          // A delegated completion on the earlier run lands after the later run completed.
          streamDomainEvents: Stream.make(completed(laterRun), completed(earlierRun)).pipe(
            Stream.ensuring(Deferred.succeed(streamDone, undefined)),
          ),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command.commandId);
              return { sequence: 1, storedEvents: [] };
            }),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThread: () => Effect.succeed(data.thread),
          getThreadRecords: (_threadId, _keys, options) =>
            Effect.succeed({
              ...data,
              messages: data.messages.filter(
                (message) =>
                  options?.messageRunIds === undefined ||
                  (message.runId !== null && options.messageRunIds.includes(message.runId)),
              ),
            }),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            idleCompaction: "beforeCacheExpires",
          }),
        }),
      );
      yield* Effect.gen(function* () {
        const service = yield* IdleCompactionService.make;
        yield* service.start();
        yield* Deferred.await(streamDone);
        yield* TestClock.adjust(9 * MINUTE_MS);
      }).pipe(Effect.provide(dependencies));
      expect(dispatched).toEqual(["server:idle-compact:idle-thread:run-2"]);
    }),
  );
});

describe("idleHandoffWindow", () => {
  const HOUR_MS = 60 * MINUTE_MS;
  const idleOnly = { handoffIdleThreads: true, handoffAtContextTokens: null };
  it.each([
    {
      name: "Claude's hour-long cache hands off just before it expires",
      driver: "claudeAgent",
      usage: { cacheTtlMs: HOUR_MS, cacheExpiresInMs: 50 * MINUTE_MS },
      window: { startMs: NOW_MS + 48 * MINUTE_MS, endMs: NOW_MS + 50 * MINUTE_MS },
    },
    {
      name: "an expired hour-long cache is not read again",
      driver: "claudeAgent",
      usage: { cacheTtlMs: HOUR_MS, cacheExpiresInMs: -MINUTE_MS },
      window: null,
    },
    {
      name: "Claude's five-minute cache waits an hour",
      driver: "claudeAgent",
      usage: { cacheTtlMs: 5 * MINUTE_MS, cacheExpiresInMs: 4 * MINUTE_MS },
      window: { startMs: NOW_MS + HOUR_MS, endMs: Number.POSITIVE_INFINITY },
    },
    {
      name: "Codex reports no cache lifetime and waits an hour",
      driver: "codex",
      usage: {},
      window: { startMs: NOW_MS + HOUR_MS, endMs: Number.POSITIVE_INFINITY },
    },
    { name: "other providers never hand off", driver: "cursor", usage: {}, window: null },
    {
      name: "an earlier native session's cache does not count",
      driver: "claudeAgent",
      usage: { cacheTtlMs: HOUR_MS, cacheExpiresInMs: 50 * MINUTE_MS },
      movedSession: true,
      window: { startMs: NOW_MS + HOUR_MS, endMs: Number.POSITIVE_INFINITY },
    },
  ])("$name", ({ driver, usage, window, ...test }) => {
    const data = records(usage);
    data.providerThreads = [
      {
        ...data.providerThreads[0]!,
        driver: ProviderDriverKind.make(driver),
        ...("movedSession" in test
          ? {
              nativeThreadRef: {
                driver: ProviderDriverKind.make(driver),
                nativeId: "new",
                strength: "strong" as const,
              },
            }
          : {}),
      },
    ];
    if ("movedSession" in test)
      data.providerTurns = data.providerTurns.map((turn) => ({
        ...turn,
        nativeThreadRef: {
          driver: ProviderDriverKind.make(driver),
          nativeId: "old",
          strength: "strong" as const,
        },
      }));
    const result = idleHandoffWindow(data, NOW_MS, idleOnly);
    expect(result === null ? null : { startMs: result.startMs, endMs: result.endMs }).toEqual(
      window,
    );
  });

  it("skips settled threads, its own handoff and side conversations, but not a typed $handoff", () => {
    const settled = records();
    settled.thread = { ...settled.thread, settledAt: at() };
    expect(idleHandoffWindow(settled, NOW_MS, idleOnly)).toBeNull();
    const handedOff = records();
    handedOff.messages = [idleHandoffMessage(handedOff.messages[0]!)];
    expect(idleHandoffWindow(handedOff, NOW_MS, idleOnly)).toBeNull();
    const typed = records();
    typed.messages = [{ ...typed.messages[0]!, text: IDLE_HANDOFF_TEXT }];
    expect(idleHandoffWindow(typed, NOW_MS, idleOnly)?.runId).toBe(runId);
    // A schedule's side conversation ran in its own session, so the thread's own run decides.
    const side = records();
    const sideMessageId = MessageId.make("side-message");
    side.runs = [
      ...side.runs,
      {
        ...side.runs[0]!,
        id: RunId.make("side-run"),
        ordinal: 2,
        userMessageId: sideMessageId,
        freshContext: true,
      },
    ];
    side.messages = [
      ...side.messages,
      {
        ...side.messages[0]!,
        id: sideMessageId,
        scheduledTaskId: ScheduledTaskId.make("schedule"),
      },
    ];
    expect(idleHandoffWindow(side, NOW_MS, idleOnly)?.runId).toBe(runId);
  });

  it("hands off right after the turn from the token limit, but not after a compaction or a typed $handoff, or before a child's result", () => {
    const atLimit = { handoffIdleThreads: false, handoffAtContextTokens: 300_000 };
    const reason = (data: IdleCompactionRecords) =>
      idleHandoffWindow(data, NOW_MS, atLimit)?.reason ?? null;
    const long = records({ usedTokens: 300_000 });
    expect(idleHandoffWindow(long, NOW_MS, atLimit)).toMatchObject({
      reason: "contextTokens",
      startMs: NOW_MS + SIZE_DELAY_MS,
    });
    expect(reason(records({ usedTokens: 299_999 }))).toBeNull();
    const compacted = records({ usedTokens: 300_000 });
    compacted.messages = [{ ...compacted.messages[0]!, text: "/compact" }];
    expect(reason(compacted)).toBeNull();
    const typed = records({ usedTokens: 300_000 });
    typed.messages = [{ ...typed.messages[0]!, text: `${IDLE_HANDOFF_TEXT} to the next session` }];
    expect(reason(typed)).toBeNull();
    const child = (status: "running" | "completed") =>
      ({ type: "subagent", origin: "app_owned", status }) as OrchestrationV2TurnItem;
    expect(reason({ ...long, turnItems: [child("running")] })).toBeNull();
    expect(reason({ ...long, turnItems: [child("completed")] })).toBe("contextTokens");
  });
});

describe("idleHandoffNoteSource", () => {
  const handoffId = RunId.make("handoff-run");
  const sideMessageId = MessageId.make("side-message");
  const messages = [{ id: sideMessageId, scheduledTaskId: ScheduledTaskId.make("nightly") }];
  const run = (
    ordinal: number,
    status: "completed" | "failed",
    providerThread: string,
    options: {
      readonly fresh?: boolean;
      readonly freshAfterIdleHandoff?: RunId;
      readonly side?: boolean;
    } = {},
  ) => ({
    ordinal,
    status,
    startedAt: at(),
    providerThreadId: ProviderThreadId.make(providerThread),
    freshContext: options.fresh === true || options.freshAfterIdleHandoff !== undefined,
    userMessageId: options.side === true ? sideMessageId : MessageId.make(`message-${ordinal}`),
    ...(options.freshAfterIdleHandoff === undefined
      ? {}
      : { freshAfterIdleHandoff: options.freshAfterIdleHandoff }),
  });
  const handoff = run(2, "completed", "old-session");
  const side = run(3, "completed", "side-session", { fresh: true, side: true });
  it.each([
    [
      "the first run of the fresh session",
      [handoff],
      run(3, "completed", "new", { freshAfterIdleHandoff: handoffId }),
      handoffId,
    ],
    [
      "the first run after a schedule's side conversation",
      [handoff, side],
      run(4, "completed", "new", { freshAfterIdleHandoff: handoffId }),
      handoffId,
    ],
    [
      "the next run after that first one failed",
      [handoff, run(3, "failed", "new", { freshAfterIdleHandoff: handoffId })],
      run(4, "completed", "new"),
      handoffId,
    ],
    [
      "the next run after a provider switch that followed a failed first run",
      [handoff, run(3, "failed", "new", { freshAfterIdleHandoff: handoffId })],
      run(4, "completed", "other"),
      handoffId,
    ],
    ["a run that kept the old session", [handoff], run(3, "completed", "old-session"), undefined],
    ["a session /clear started", [handoff], run(3, "completed", "new", { fresh: true }), undefined],
    [
      "a run after a /clear that followed a failed first run",
      [
        handoff,
        run(3, "failed", "new", { freshAfterIdleHandoff: handoffId }),
        run(4, "completed", "clear", { fresh: true }),
      ],
      run(5, "completed", "clear"),
      undefined,
    ],
    [
      "a run after the fresh session completed a turn",
      [handoff, run(3, "completed", "new", { freshAfterIdleHandoff: handoffId })],
      run(4, "completed", "new"),
      undefined,
    ],
    [
      "a run after the provider switched to had completed a turn",
      [
        handoff,
        run(3, "failed", "new", { freshAfterIdleHandoff: handoffId }),
        run(4, "completed", "other"),
      ],
      run(5, "completed", "other"),
      undefined,
    ],
    [
      "a schedule's side conversation while the note is undelivered",
      [handoff, run(3, "failed", "new", { freshAfterIdleHandoff: handoffId })],
      run(4, "completed", "side-session", { fresh: true, side: true }),
      undefined,
    ],
  ] as const)("finds the handoff for %s", (_, earlier, current, source) => {
    expect(idleHandoffNoteSource([...earlier, current], messages, current)).toBe(source);
  });
});

describe("idleHandoffNote", () => {
  const messageId = MessageId.make("handoff-message");
  const base = (id: string, ordinal: number) => ({
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at(),
    completedAt: at(),
    updatedAt: at(),
  });
  const items = (createdBy: "agent" | "user"): ReadonlyArray<OrchestrationV2TurnItem> => [
    {
      ...base("prompt", 1),
      type: "user_message",
      messageId,
      createdBy,
      creationSource: createdBy === "agent" ? "server" : "web",
      inputIntent: "turn_start",
      text: IDLE_HANDOFF_TEXT,
      attachments: [],
    },
    {
      ...base("final", 2),
      type: "assistant_message",
      messageId: MessageId.make("final"),
      text: "Saved notes/resume.md. Next: run the tests.",
      streaming: false,
    },
    {
      ...base("commentary", 3),
      type: "assistant_message",
      phase: "commentary",
      messageId: MessageId.make("commentary"),
      text: "Writing the note.",
      streaming: false,
    },
  ];

  it("carries the handoff's last answer, and nothing for a $handoff someone typed", () => {
    const note = idleHandoffNote(items("agent"), { userMessageId: messageId });
    expect(note).toContain("Saved notes/resume.md. Next: run the tests.");
    expect(note).not.toContain("Writing the note.");
    expect(idleHandoffNote(items("user"), { userMessageId: messageId })).toBeNull();
  });
});

describe("IdleHandoffService", () => {
  it.effect.each([
    {
      driver: "claudeAgent",
      usage: { cacheTtlMs: 60 * MINUTE_MS, cacheExpiresInMs: 60 * MINUTE_MS },
      dueMs: 58 * MINUTE_MS,
    },
    { driver: "codex", usage: {}, dueMs: 60 * MINUTE_MS },
    { driver: "codex", usage: {}, dueMs: 60 * MINUTE_MS, off: true },
    // An earlier handoff for idleness does not count against the one by size.
    {
      driver: "claudeAgent",
      usage: { usedTokens: 300_000 },
      dueMs: SIZE_DELAY_MS,
      atTokens: 300_000,
      earlierHandoff: `idle-handoff:${threadId}:${runId}`,
    },
    // The run's end queued a delegated child's result, which belongs to this session.
    {
      driver: "claudeAgent",
      usage: { usedTokens: 300_000 },
      dueMs: SIZE_DELAY_MS,
      atTokens: 300_000,
      queuedDuringDelay: true,
    },
    // Handed off by size once, so only the idle hour hands this session off again.
    {
      driver: "codex",
      usage: { usedTokens: 300_000 },
      dueMs: 60 * MINUTE_MS,
      atTokens: 300_000,
      earlierHandoff: `context-handoff:${threadId}:${providerThreadId}`,
    },
    { driver: "codex", usage: {}, dueMs: 60 * MINUTE_MS, noSkill: true },
    { driver: "claudeAgent", usage: {}, dueMs: 60 * MINUTE_MS, agentOnlySkill: true },
    // The server's own list offers `$handoff`, but the thread's workspace has not been scanned.
    { driver: "codex", usage: {}, dueMs: 60 * MINUTE_MS, workspaceUnknown: true },
  ] as const)(
    "sends the handoff once the $driver thread is due (off: $off, no skill: $noSkill)",
    (test) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const base = records(test.usage);
        const workspace = "/idle-handoff-workspace";
        const data: OrchestrationV2ThreadProjection = {
          ...base,
          thread: { ...base.thread, worktreePath: workspace },
          providerThreads: base.providerThreads.map((thread) => ({
            ...thread,
            driver: ProviderDriverKind.make(test.driver),
          })),
          attempts: [],
          nodes: [],
          subagents: [],
          providerSessions: [],
          plans: [],
          checkpointScopes: [],
          checkpoints: [],
          contextHandoffs: [],
          visibleTurnItems: [],
          updatedAt: at(),
        };
        // Only the thread's workspace list decides; the server's own list is another folder's.
        const handoffSkill = {
          name: "noSkill" in test ? "review" : "handoff",
          path: "/skills",
          enabled: true,
          // Claude skills with user-invocable: false are for agents only.
          ...("agentOnlySkill" in test ? { userInvocable: false } : {}),
        };
        const providers = [
          {
            instanceId,
            skills: [{ name: "handoff", path: "/skills", enabled: true }],
            workspaceSnapshots:
              "workspaceUnknown" in test ? [] : [{ cwd: workspace, skills: [handoffSkill] }],
          },
        ] as unknown as ReadonlyArray<ServerProvider>;
        const dispatched: Array<{ readonly text: string; readonly createdBy: string }> = [];
        let threadReads = 0;
        const streamDone = yield* Deferred.make<void>();
        const dependencies = Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.make({
              id: EventId.make("idle-completed"),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: at(),
              payload: data.runs[0]!,
            }).pipe(Stream.ensuring(Deferred.succeed(streamDone, undefined))),
            dispatch: (command) =>
              Effect.sync(() => {
                if (command.type === "message.dispatch")
                  dispatched.push({ text: command.text, createdBy: command.createdBy });
                return { sequence: 1, storedEvents: [] };
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(data.thread),
            getThreadRecords: (_threadId, _fields, filter) =>
              Effect.sync(() => {
                if (filter?.messageIds !== undefined) {
                  const id = "earlierHandoff" in test ? MessageId.make(test.earlierHandoff) : null;
                  return {
                    ...data,
                    messages:
                      id !== null && filter.messageIds.includes(id)
                        ? [{ ...idleHandoffMessage(data.messages[0]!), id }]
                        : [],
                  };
                }
                const run = data.runs[0]!;
                if (filter?.latestRunLimit !== undefined) threadReads += 1;
                return "queuedDuringDelay" in test && threadReads > 1
                  ? {
                      ...data,
                      runs: [
                        run,
                        {
                          ...run,
                          id: RunId.make("queued-run"),
                          ordinal: 2,
                          status: "queued" as const,
                        },
                      ],
                    }
                  : data;
              }),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              handoffIdleThreads: !("off" in test),
              handoffAtContextTokens: "atTokens" in test ? test.atTokens : null,
            }),
          }),
          Layer.mock(ProjectStore.ProjectStoreV2)({ get: () => Effect.succeedNone }),
          Layer.mock(ProjectService.ProjectService)({
            workspaceScanDirectory: (cwd: string) => Effect.succeed(cwd),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed(providers),
            refreshWorkspaceSnapshot: () => Effect.succeed(providers),
          }),
        );
        const sent: Array<number> = [];
        yield* Effect.gen(function* () {
          const service = yield* IdleHandoffService.make;
          yield* service.start();
          yield* Deferred.await(streamDone);
          yield* TestClock.adjust(test.dueMs - 1);
          sent.push(dispatched.length);
          yield* TestClock.adjust(1);
          sent.push(dispatched.length);
        }).pipe(Effect.provide(dependencies));
        const skipped =
          "off" in test ||
          "noSkill" in test ||
          "agentOnlySkill" in test ||
          "workspaceUnknown" in test ||
          "queuedDuringDelay" in test;
        expect(sent).toEqual(skipped ? [0, 0] : [0, 1]);
        if (!skipped) expect(dispatched).toEqual([{ text: IDLE_HANDOFF_TEXT, createdBy: "agent" }]);
      }),
  );
});
