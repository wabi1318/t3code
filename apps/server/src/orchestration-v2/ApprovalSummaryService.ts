import { type RunId, type RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2SummarizeApprovalInput,
  type OrchestrationV2SummarizeApprovalResult,
  OrchestrationV2SummarizeApprovalError,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { isProviderTextGenerationCapable, type ServerProvider } from "@t3tools/contracts/server";
import { type ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import type {
  CommandSummaryGenerationInput,
  CommandSummaryGenerationResult,
} from "@t3tools/provider-core/server/textGeneration";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { hasClaudeManagedMcpConfig } from "../provider/Drivers/ClaudeHome.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

export class ApprovalSummaryService extends Context.Service<
  ApprovalSummaryService,
  {
    /** Explains the command a pending approval asks about; clients that ask again share one answer. */
    readonly summarize: (
      input: OrchestrationV2SummarizeApprovalInput,
    ) => Effect.Effect<
      OrchestrationV2SummarizeApprovalResult,
      OrchestrationV2SummarizeApprovalError
    >;
  }
>()("t3/orchestration-v2/ApprovalSummaryService") {}

const SUMMARY_CACHE_CAPACITY = 200;
// Long enough for every client on one approval, short enough that a wrong summary is not kept for good.
const SUMMARY_TTL = Duration.hours(1);
// A summary of only the beginning could hide what the rest does, so longer commands get none.
const MAX_COMMAND_CHARS = 40_000;
const NO_SUMMARY: OrchestrationV2SummarizeApprovalResult = { summary: null };

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
// The command is text an agent wrote and could steer the model that explains it. Claude and Codex
// give that model no tools to read files or run commands; Antigravity fails at its first tool call.
// Not listed: OpenCode lets it read files, Muse keeps its tools, and Pi's extensions can move a run
// to another vendor unannounced.
const EXPLAINING_DRIVERS: ReadonlySet<ProviderDriverKind> = new Set([
  ProviderDriverKind.make("antigravity"),
  CLAUDE_DRIVER,
  ProviderDriverKind.make("codex"),
]);

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });

/** The command a pending approval asks about, with the run that asks. */
export function pendingCommand(
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  requestId: RuntimeRequestId,
): { readonly command: string; readonly runId: RunId } | null {
  for (const item of turnItems) {
    if (item.type !== "approval_request" || item.requestId !== requestId) continue;
    const command = item.prompt?.slice(0, item.shellCommandLength ?? 0);
    if (item.status !== "waiting" || !command?.trim() || command.length > MAX_COMMAND_CHARS) {
      return null;
    }
    return item.runId === null ? null : { command, runId: item.runId };
  }
  return null;
}

/** The model that explains a command `selection` asked about: always the same provider's, or none. */
export function summaryModelSelection(
  provider: ServerProvider,
  selection: ModelSelection,
  settings: Pick<ServerSettingsValue, "textGenerationModelSelection">,
  claudeHasManagedMcp: boolean,
): ModelSelection | null {
  if (!EXPLAINING_DRIVERS.has(provider.driver) || !isProviderTextGenerationCapable(provider)) {
    return null;
  }
  // Claude Code cannot turn managed MCP tools off, so every explanation would fail.
  if (provider.driver === CLAUDE_DRIVER && claudeHasManagedMcp) return null;
  const { instanceId, model } = selection;
  if (settings.textGenerationModelSelection.instanceId === instanceId) {
    return settings.textGenerationModelSelection;
  }
  const small = DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[provider.driver];
  return {
    instanceId,
    model:
      small !== undefined && provider.models.some((candidate) => candidate.slug === small)
        ? small
        : model,
  };
}

type SummaryRequest = Omit<CommandSummaryGenerationInput, "cwd">;

/** Clients that ask for the same summary share one answer for a while; a failed one is asked again. */
export const makeSummaryCache = <E, R>(
  generate: (request: SummaryRequest) => Effect.Effect<CommandSummaryGenerationResult, E, R>,
) =>
  Cache.makeWith(generate, {
    capacity: SUMMARY_CACHE_CAPACITY,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? SUMMARY_TTL : Duration.zero),
  });

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;

  // One fixed folder outside every project: agents read instruction files from where they run,
  // and Claude Code keeps an entry for each folder.
  const cwd = path.join(config.providerStatusCacheDir, "approval-summary");

  const summaries = yield* makeSummaryCache(
    Effect.fn("ApprovalSummaryService.generate")(function* (request: SummaryRequest) {
      yield* fileSystem.makeDirectory(cwd, { recursive: true });
      return yield* textGeneration.generateCommandSummary({ ...request, cwd });
    }),
  );

  const summarize: ApprovalSummaryService["Service"]["summarize"] = Effect.fn(
    "ApprovalSummaryService.summarize",
  )(
    function* (input) {
      const settings = yield* serverSettings.getSettings;
      if (!settings.approvalSummariesEnabled) return NO_SUMMARY;
      const { thread, turnItems } = yield* threads.getThreadRecords(input.threadId, ["turnItems"], {
        turnItemRequestIds: [input.requestId],
        turnItemTypes: ["approval_request"],
      });
      const pending = pendingCommand(turnItems, input.requestId);
      if (pending === null) return NO_SUMMARY;
      // The run knows which provider asks; the thread may have another one selected by now.
      const { runs } = yield* threads.getThreadRecords(input.threadId, ["runs"], {
        runIds: [pending.runId],
      });
      const run = runs.find((candidate) => candidate.id === pending.runId);
      if (run === undefined) return NO_SUMMARY;
      const instance = yield* providers.getInstance(run.modelSelection.instanceId);
      if (instance === undefined) return NO_SUMMARY;
      const { projectId } = thread;
      const modelSelection = summaryModelSelection(
        yield* instance.snapshot.getSnapshot,
        run.modelSelection,
        resolveProjectSettings(settings, projectId).settings,
        yield* hasClaudeManagedMcpConfig().pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
        ),
      );
      if (modelSelection === null) return NO_SUMMARY;
      return yield* Cache.get(summaries, {
        command: pending.command,
        language: languageNames.of(input.language) ?? input.language,
        modelSelection,
        projectId,
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Failed to summarize a command waiting for approval.", {
            threadId: input.threadId,
            requestId: input.requestId,
            cause,
          }),
        ),
        Effect.mapError(
          () =>
            new OrchestrationV2SummarizeApprovalError({
              threadId: input.threadId,
              requestId: input.requestId,
            }),
        ),
      ),
  );

  return ApprovalSummaryService.of({ summarize });
});

export const layer = Layer.effect(ApprovalSummaryService, make);
