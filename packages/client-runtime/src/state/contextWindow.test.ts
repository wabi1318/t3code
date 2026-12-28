import { ProviderThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import {
  CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
  formatClaudeResumeCompactionQuestion,
} from "@t3tools/shared/claudeCompaction";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  compactBeforeSendTokens,
  derivePromptCacheLifetime,
  latestPromptCacheReport,
} from "./contextWindow.ts";
import type { ThreadStructure } from "./models.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const claudeWork = ProviderInstanceId.make("claude_work");
const claudeOtherHome = ProviderInstanceId.make("claude_other_home");
const codex = ProviderInstanceId.make("codex");
const lastTurnAt = "2026-10-30T14:23:02.000Z";
const returnedAt = "2026-10-30T23:03:21.000Z";

function sendInput(
  overrides: {
    readonly usedTokens?: number;
    readonly promptCacheTtlMs?: number;
    readonly now?: string;
    readonly settings?: Partial<ServerSettings>;
    readonly source?: ProviderInstanceId;
    readonly selected?: ProviderInstanceId;
    readonly onlyEarlierConversationUsage?: boolean;
    readonly unstartedFork?: boolean;
    readonly slashCommands?: ReadonlyArray<string>;
    readonly dismissed?: boolean;
    readonly heldQueue?: boolean;
    readonly pendingRequest?: boolean;
    readonly onlyCompactMessages?: boolean;
    readonly promptOutsideWindow?: boolean;
    readonly text?: string;
    readonly threadIdle?: boolean;
    readonly rewound?: boolean;
  } = {},
) {
  const source = overrides.source ?? claude;
  const sourceSelection = {
    instanceId: source,
    model: source === codex ? "gpt-5.4" : "claude-opus-4-6",
  };
  const providers = [
    { instanceId: claude, driver: "claudeAgent", groupKey: "claude:~/.claude" },
    { instanceId: claudeWork, driver: "claudeAgent", groupKey: "claude:~/.claude" },
    { instanceId: claudeOtherHome, driver: "claudeAgent", groupKey: "claude:~/.claude-other" },
    { instanceId: codex, driver: "codex", groupKey: "codex:~/.codex" },
  ].map(({ instanceId, driver, groupKey }) => ({
    instanceId,
    driver: ProviderDriverKind.make(driver),
    continuation: { groupKey },
    slashCommands: (overrides.slashCommands ?? ["compact"]).map((name) => ({ name })),
  })) as unknown as ReadonlyArray<ServerProvider>;
  const providerThread = (id: string) => ({
    id: ProviderThreadId.make(id),
    driver: providers.find((provider) => provider.instanceId === source)!.driver,
    providerInstanceId: source,
    contextUsage: null,
    updatedAt: DateTime.makeUnsafe(lastTurnAt),
  });
  const visibleTurnItems =
    overrides.promptOutsideWindow === true
      ? [{ item: { type: "assistant_message", text: "Build fixed" } }]
      : [
          {
            item: {
              type: "user_message",
              runId: RunId.make("run-1"),
              text: overrides.onlyCompactMessages === true ? "/compact" : "Fix the build",
              attachments: [],
            },
          },
        ];
  const projection = {
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      providerInstanceId: source,
      modelSelection: sourceSelection,
      activeProviderThreadId: ProviderThreadId.make("provider-thread-current"),
    },
    providerThreads: [
      providerThread("provider-thread-earlier"),
      providerThread("provider-thread-current"),
    ],
    providerTurns: [
      {
        providerThreadId: ProviderThreadId.make(
          overrides.onlyEarlierConversationUsage === true
            ? "provider-thread-earlier"
            : "provider-thread-current",
        ),
        runAttemptId: "attempt-1",
        tokenUsage: {
          usedTokens: overrides.usedTokens ?? 293_611,
          updatedAt: lastTurnAt,
          ...(overrides.promptCacheTtlMs === undefined
            ? {}
            : { promptCacheTtlMs: overrides.promptCacheTtlMs }),
        },
      },
    ],
    runs: [
      {
        id: RunId.make("run-1"),
        ordinal: 1,
        providerInstanceId: source,
        modelSelection: sourceSelection,
        status: overrides.rewound === true ? "rolled_back" : "completed",
        startedAt: "2026-10-30T14:20:00.000Z",
        contextHandoffId: null,
      },
      ...(overrides.heldQueue === true
        ? [{ id: RunId.make("queued-run"), status: "queued", queueHeld: true, startedAt: null }]
        : []),
    ],
    attempts: [{ id: "attempt-1", runId: RunId.make("run-1") }],
    runtimeRequests: [
      ...(overrides.dismissed === true
        ? [
            {
              kind: "user_input",
              status: "resolved",
              answers: {
                [formatClaudeResumeCompactionQuestion({
                  ageMinutes: 90,
                  estimatedTokens: 250_000,
                })]: CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
              },
            },
          ]
        : []),
      ...(overrides.pendingRequest === true ? [{ kind: "approval", status: "pending" }] : []),
    ],
    visibleTurnItems,
  } as unknown as ThreadStructure;
  if (overrides.unstartedFork === true) {
    Object.assign(projection, {
      thread: {
        ...projection.thread,
        activeProviderThreadId: null,
        forkedFrom: { type: "run", threadId: "source-thread", runId: "source-run" },
      },
      runs: [],
      providerThreads: [],
      providerTurns: [],
      contextTransfers: [
        {
          type: "fork",
          targetThreadId: projection.thread.id,
          sourceThreadId: "source-thread",
          sourcePoint: { runId: "source-run" },
          sourceProviderInstanceId: source,
          status: "pending",
          sourceTokenUsage: { usedTokens: 293_611, updatedAt: lastTurnAt },
        },
      ],
    });
  }
  const selected = overrides.selected ?? claude;
  return {
    projection,
    visibleTurnItems: visibleTurnItems as never,
    selection: {
      instanceId: selected,
      model: selected === codex ? "gpt-5.4" : "claude-opus-4-6",
    },
    providers,
    settings: { ...DEFAULT_SERVER_SETTINGS, ...overrides.settings },
    text: overrides.text ?? "back again",
    threadIdle: overrides.threadIdle ?? true,
    now: overrides.now ?? returnedAt,
  };
}

describe("derivePromptCacheLifetime", () => {
  const requestAtMs = Date.parse(lastTurnAt);
  it.each([
    {
      name: "Claude's reported expiry",
      usage: { promptCacheExpiresAt: "2026-10-30T15:23:02.000Z" },
      lifetime: { kind: "expires", expiresAtMs: requestAtMs + 60 * 60_000 },
    },
    {
      // The usage time is when the reply ended, so a lifetime counted from it would run long.
      name: "a lifetime without its expiry",
      usage: { promptCacheTtlMs: 5 * 60_000 },
      lifetime: { kind: "unknown", lastRequestAtMs: requestAtMs },
    },
    {
      name: "Codex, which reports no lifetime",
      usage: {},
      lifetime: { kind: "unknown", lastRequestAtMs: requestAtMs },
    },
  ] as const)("$name", ({ usage, lifetime }) => {
    expect(derivePromptCacheLifetime({ ...usage, updatedAt: lastTurnAt })).toEqual(lifetime);
  });
});

describe("latestPromptCacheReport", () => {
  it("takes the model of the run whose turn reported the active session's latest usage", () => {
    const active = ProviderThreadId.make("provider-thread-current");
    const run = (id: string, model: string) => ({
      id: RunId.make(id),
      rootNodeId: `node-${id}`,
      modelSelection: { instanceId: claude, model },
    });
    const turn = (attempt: string, updatedAt: string, providerThreadId = active) => ({
      providerThreadId,
      runAttemptId: attempt,
      nodeId: "unused",
      tokenUsage: { usedTokens: 1, updatedAt },
    });
    const projection = {
      // The thread already shows the next pick, and run-3 started on it but never reported.
      thread: {
        activeProviderThreadId: active,
        modelSelection: { instanceId: claude, model: "claude-sonnet-4-6" },
      },
      providerThreads: [{ id: active, nativeThreadRef: { nativeId: "session-old" } }],
      runs: [
        run("run-1", "claude-haiku-4-5"),
        run("run-2", "claude-opus-4-6"),
        run("run-3", "claude-sonnet-4-6"),
      ],
      attempts: [
        { id: "attempt-1", runId: RunId.make("run-1") },
        { id: "attempt-2", runId: RunId.make("run-2") },
        { id: "attempt-other", runId: RunId.make("run-1") },
      ],
      providerTurns: [
        turn("attempt-1", "2026-10-30T14:00:00.000Z"),
        turn("attempt-2", "2026-10-30T14:23:02.000Z"),
        turn(
          "attempt-other",
          "2026-10-30T15:00:00.000Z",
          ProviderThreadId.make("provider-thread-earlier"),
        ),
      ],
    } as unknown as ThreadStructure;
    const report = latestPromptCacheReport(projection);
    expect(report?.model).toBe("claude-opus-4-6");
    expect(report?.usage.updatedAt).toBe("2026-10-30T14:23:02.000Z");
    // A reported id such as a dated one never matches a selection, and an unparsable time loses.
    const reported = {
      ...projection,
      providerTurns: [
        ...projection.providerTurns.map((entry) => ({
          ...entry,
          model: "claude-opus-4-6-20251101",
        })),
        turn("attempt-1", "not a time"),
      ],
    } as unknown as ThreadStructure;
    expect(latestPromptCacheReport(reported)?.model).toBe("claude-opus-4-6");
    // After the row moved to a new native session, the old session's turns report nothing.
    const moved = {
      ...projection,
      providerThreads: [{ id: active, nativeThreadRef: { nativeId: "session-new" } }],
      providerTurns: projection.providerTurns.map((entry) => ({
        ...entry,
        nativeThreadRef: { nativeId: "session-old" },
      })),
    } as unknown as ThreadStructure;
    expect(latestPromptCacheReport(moved)).toBeNull();
  });
});

describe("compactBeforeSendTokens", () => {
  it.each([
    { name: "a stale Claude thread over 200K", expected: true },
    { name: "within the fallback TTL", now: "2026-10-30T15:23:02.000Z", expected: false },
    { name: "under 200K", usedTokens: 150_000, expected: false },
    { name: "with idle compaction off", settings: { idleCompaction: "off" }, expected: false },
    { name: "on a Codex thread", source: codex, selected: codex, expected: false },
    {
      name: "after Claude's resume dialog was answered Don't ask again",
      dismissed: true,
      expected: false,
    },
    { name: "while the thread is working", threadIdle: false, expected: false },
    { name: "after the turn that filled it was rewound", rewound: true, expected: false },
  ] as const)("$name", ({ name: _name, expected, ...overrides }) => {
    expect(compactBeforeSendTokens(sendInput(overrides as Parameters<typeof sendInput>[0]))).toBe(
      expected ? 293_611 : null,
    );
  });
});
