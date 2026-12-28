import { expect, it } from "@effect/vitest";
import { RunId, RuntimeRequestId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as Cache from "effect/Cache";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  makeSummaryCache,
  pendingCommand,
  summaryModelSelection,
} from "./ApprovalSummaryService.ts";

const HAIKU = "claude-haiku-5-5";
const OPUS = "claude-opus-5-5";
const select = (instanceId: string, model: string): ModelSelection => ({
  instanceId: ProviderInstanceId.make(instanceId),
  model,
});
const claudeOpus = select("claude-work", OPUS);
const codexLuna = select("codex", "gpt-6-luna");

const threadId = ThreadId.make("thread");
const requestId = RuntimeRequestId.make("request");
const runId = RunId.make("run");
type Approval = Extract<OrchestrationV2TurnItem, { type: "approval_request" }>;
const approval = (overrides: Partial<Approval> = {}): Approval => ({
  id: TurnItemId.make("item"),
  type: "approval_request",
  threadId,
  runId,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "waiting",
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: DateTime.makeUnsafe(0),
  requestId,
  requestKind: "command",
  prompt: "rm -rf build\ncwd /repo",
  shellCommandLength: "rm -rf build".length,
  ...overrides,
});

it("explains the command alone, for the run that asks", () => {
  expect(pendingCommand([approval()], requestId)).toEqual({ command: "rm -rf build", runId });
});

it.each<[string, Partial<Approval>]>([
  ["an answered approval", { status: "completed" }],
  ["another approval", { requestId: RuntimeRequestId.make("other") }],
  ["an approval of something other than a shell command", { shellCommandLength: undefined }],
  ["a command whose run is unknown", { runId: null }],
  [
    "a command too long to explain whole",
    { prompt: "x".repeat(40_001), shellCommandLength: 40_001 },
  ],
])("leaves %s unexplained", (_, overrides) => {
  expect(pendingCommand([approval(overrides)], requestId)).toBeNull();
});

it.each<{
  readonly name: string;
  readonly driver?: string;
  readonly models?: ReadonlyArray<string>;
  readonly supportsTextGeneration?: boolean;
  readonly selection?: ModelSelection;
  readonly helper?: ModelSelection;
  readonly claudeHasManagedMcp?: boolean;
  readonly expected: ModelSelection | null;
}>([
  {
    name: "uses the provider's small model when the helper model is another provider's",
    expected: select("claude-work", HAIKU),
  },
  {
    name: "uses the helper model when it runs on the same provider",
    helper: select("claude-work", "claude-sonnet-5-5"),
    expected: select("claude-work", "claude-sonnet-5-5"),
  },
  {
    name: "uses the run's model when the provider lacks its small one",
    models: [OPUS],
    expected: claudeOpus,
  },
  {
    name: "uses none when the provider cannot generate text",
    supportsTextGeneration: false,
    expected: null,
  },
  {
    name: "uses none when the run may have moved to another vendor",
    driver: "pi",
    expected: null,
  },
  {
    name: "uses none when the explaining model could use tools",
    driver: "opencode",
    expected: null,
  },
  {
    name: "uses no Claude that keeps an administrator's MCP tools",
    claudeHasManagedMcp: true,
    expected: null,
  },
  {
    name: "uses other providers next to an administrator's MCP servers for Claude",
    driver: "codex",
    models: [codexLuna.model],
    selection: codexLuna,
    claudeHasManagedMcp: true,
    expected: codexLuna,
  },
])("$name", ({ driver = "claudeAgent", models = [HAIKU, OPUS], expected, ...options }) => {
  const selection = options.selection ?? claudeOpus;
  const provider: ServerProvider = {
    instanceId: selection.instanceId,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    version: null,
    checkedAt: "1970-01-01T00:00:00Z",
    slashCommands: [],
    skills: [],
    driver: ProviderDriverKind.make(driver),
    models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
    ...(options.supportsTextGeneration === false ? { supportsTextGeneration: false } : {}),
  };
  expect(
    summaryModelSelection(
      provider,
      selection,
      { textGenerationModelSelection: options.helper ?? codexLuna },
      options.claudeHasManagedMcp ?? false,
    ),
  ).toEqual(expected);
});

const summaryRequest = (language: string) => ({
  command: "rm -rf build",
  language,
  modelSelection: { ...claudeOpus },
});

it.effect("writes one summary per language, even when the client that asked first leaves", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const languages: string[] = [];
    const summaries = yield* makeSummaryCache(({ language }) =>
      Effect.sync(() => languages.push(language)).pipe(
        Effect.andThen(Deferred.succeed(started, undefined)),
        Effect.andThen(Deferred.await(release)),
        Effect.as({ summary: language }),
      ),
    );
    // Each request arrives as its own object.
    const ask = (language: string) => Cache.get(summaries, summaryRequest(language));
    const first = yield* Effect.forkChild(ask("ja"), { startImmediately: true });
    yield* Deferred.await(started);
    const second = yield* Effect.forkChild(ask("ja"), { startImmediately: true });
    yield* Fiber.interrupt(first);
    yield* Deferred.succeed(release, undefined);
    expect(yield* Fiber.join(second)).toEqual({ summary: "ja" });
    expect(yield* ask("ja")).toEqual({ summary: "ja" });
    expect(yield* ask("en")).toEqual({ summary: "en" });
    expect(languages).toEqual(["ja", "en"]);
  }),
);

it.effect("asks again after a failure, and once a summary is an hour old", () =>
  Effect.gen(function* () {
    const answers = [
      Effect.fail("offline"),
      Effect.succeed({ summary: "Deletes build." }),
      Effect.succeed({ summary: "Deletes build for good." }),
    ];
    const summaries = yield* makeSummaryCache(() =>
      Effect.suspend(() => answers.shift() ?? Effect.die("asked too often")),
    );
    const ask = Effect.suspend(() => Cache.get(summaries, summaryRequest("ja")));
    expect(yield* Effect.flip(ask)).toBe("offline");
    expect(yield* ask).toEqual({ summary: "Deletes build." });
    expect(yield* ask).toEqual({ summary: "Deletes build." });
    yield* TestClock.adjust("1 hour");
    expect(yield* ask).toEqual({ summary: "Deletes build for good." });
  }),
);
