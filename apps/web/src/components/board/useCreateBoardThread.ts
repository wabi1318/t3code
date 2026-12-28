import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  executeAtomQuery,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  resolveNewThreadEnvMode,
  resolveProjectSettings,
  resolveSendEnvMode,
} from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { msg, useMessages } from "gt-react";

import { newThreadId } from "~/lib/utils";
import { composerDraftHasUserContent, useComposerDraftStore } from "../../composerDraftStore";
import { readSavedT3ProjectFile } from "../../lib/t3ProjectFileDefaults";
import {
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  resolveSelectableProviderInstanceEntry,
} from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShell, readThreadShells, waitForThreadShell } from "../../state/entities";
import { readUnloadedThreadCount } from "../../state/olderSettledShelf";
import { environmentSummaries } from "../../state/presentation";
import { filesystemEnvironment } from "../../state/filesystem";
import { environmentServerConfigsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { vcsEnvironment } from "../../state/vcs";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

/** Tells the user a board thread did not start; `description` says why when that is known. */
export type ReportBoardThreadFailure = (description?: string) => void;

// The same bound as the project file read, so a host that stops answering fails the same way.
export const GIT_STATUS_WAIT_MS = 5_000;

export interface CreatedBoardThread {
  readonly threadRef: ScopedThreadRef;
  readonly runtimeMode: RuntimeMode;
  /** Someone already sent a message in it from elsewhere, so it is theirs now. */
  readonly used: boolean;
}

/**
 * Whether the project's new threads start in a worktree, which only a new thread's own composer
 * sets up. A project file that could not be read may ask for one, so it counts as a yes.
 */
export async function newThreadsUseWorktree(
  project: EnvironmentProject,
  serverSettings: ServerSettings,
  newProjectsRoot: string | null | undefined,
  readIsGitRepo: () => Promise<boolean>,
): Promise<boolean> {
  const needsProjectFile =
    resolveProjectSettings(serverSettings, project.id, project).settings.defaultThreadEnvMode ===
    null;
  // Environment queries wait for a connection, so an offline machine cannot read the file.
  const connected = appAtomRegistry
    .get(environmentSummaries.connectedEnvironmentIdsAtom)
    .includes(project.environmentId);
  const projectFile =
    needsProjectFile && connected
      ? await readSavedT3ProjectFile(project.environmentId, project.workspaceRoot)
      : null;
  if (needsProjectFile && (!connected || projectFile?._tag === "unreadable")) return true;
  const envMode = resolveNewThreadEnvMode({
    projectSettings: resolveProjectSettings(
      serverSettings,
      project.id,
      project,
      projectFile?._tag === "found" ? projectFile.file : null,
    ),
    workspaceRoot: project.workspaceRoot,
    newProjectsRoot,
    projectHasThreads:
      readThreadShells().some(
        (thread) =>
          thread.environmentId === project.environmentId && thread.projectId === project.id,
      ) ||
      readUnloadedThreadCount([{ environmentId: project.environmentId, id: project.id }], []) > 0,
  });
  if (envMode !== "worktree" || !connected) return envMode === "worktree";
  // As when a composer sends: a folder that is no repository and tracks none gets no worktree.
  const [isGitRepo, tracksGitRepositories] = await Promise.all([
    readIsGitRepo(),
    readTracksGitRepositories(project),
  ]);
  return (
    resolveSendEnvMode({ requestedEnvMode: envMode, isGitRepo, tracksGitRepositories }) ===
    "worktree"
  );
}

/** No answer in time counts as a repository. */
async function readTracksGitRepositories(project: EnvironmentProject): Promise<boolean> {
  if ((project.trackedFolders?.length ?? 0) === 0) return false;
  const tracked = await executeAtomQuery(
    appAtomRegistry,
    filesystemEnvironment.listFolders({
      environmentId: project.environmentId,
      input: { projectId: project.id },
    }),
    {
      reportDefect: false,
      reportFailure: false,
      refresh: true,
      signal: AbortSignal.timeout(GIT_STATUS_WAIT_MS),
    },
  );
  return (
    tracked._tag !== "Success" || tracked.value.folders.some((folder) => folder.state === "git")
  );
}

/**
 * The thread shows before its last command is confirmed, so the user may already type in it.
 * Returns whether the text is in its composer now.
 */
export function fillEmptyComposer(threadRef: ScopedThreadRef, text: string): boolean {
  const drafts = useComposerDraftStore.getState();
  if (composerDraftHasUserContent(drafts.getComposerDraft(threadRef))) return false;
  drafts.setPrompt(threadRef, text);
  return true;
}

export function reportBoardCommandFailure<A, E>(
  result: AtomCommandResult<A, E>,
  report: ReportBoardThreadFailure,
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  report(error instanceof Error ? error.message : undefined);
}

/**
 * Creates an empty thread in `project`, in the project's own folder, with the model and mode a
 * new thread there would get.
 */
export function useCreateBoardThread() {
  const m = useMessages();
  const createThread = useOrchestrationCommand(threadEnvironment.create, { reportFailure: false });
  const refreshLocalStatus = useAtomCommand(vcsEnvironment.refreshLocalStatusForPicker, {
    reportFailure: false,
  });

  return async (
    project: EnvironmentProject,
    title: string,
    report: ReportBoardThreadFailure,
    /** In a project whose new threads start in a worktree: no thread, or one that asks first. */
    inWorktreeProject: "decline" | "supervise",
  ): Promise<CreatedBoardThread | "worktree" | null> => {
    const config = appAtomRegistry.get(environmentServerConfigsAtom).get(project.environmentId);
    if (config === undefined) {
      // The app's own defaults can be looser than the mode this environment sets.
      report(m(msg("This project's environment has not finished loading. Try again in a moment.")));
      return null;
    }
    const { settings: serverSettings, providers } = config;
    const projectSettings = resolveProjectSettings(serverSettings, project.id, project).settings;
    // The command a composer's send uses: a status query can answer from a cache.
    const localStatus = refreshLocalStatus(
      {
        environmentId: project.environmentId,
        input: { cwd: project.workspaceRoot, omitResult: false },
      },
      { signal: AbortSignal.timeout(GIT_STATUS_WAIT_MS) },
    ).then((status) =>
      status._tag === "Success" && !("omitted" in status.value) ? status.value : null,
    );
    const usesWorktree = await newThreadsUseWorktree(
      project,
      serverSettings,
      config.newProjectsRoot,
      // No answer in time counts as a repository.
      async () => (await localStatus)?.isRepo ?? true,
    );
    if (usesWorktree && inWorktreeProject === "decline") return "worktree";
    // The project's default, else the model last picked in a composer, as a new thread would
    // start with. Either can name a provider this project turned off, and nothing checks the
    // choice again before the first message.
    const entries = providerInstanceEntriesFor(providers, serverSettings, project.id);
    const isUsable = (candidate: ModelSelection | null | undefined): candidate is ModelSelection =>
      candidate != null &&
      resolveSelectableProviderInstanceEntry(entries, candidate.instanceId)?.instanceId ===
        candidate.instanceId;
    // Picked last on another machine, its model may not exist on this one.
    const isOffered = (candidate: ModelSelection | null | undefined) =>
      isUsable(candidate) &&
      entries.some(
        (entry) =>
          entry.instanceId === candidate.instanceId &&
          entry.models.some((model) => model.slug === candidate.model),
      );
    const { stickyActiveProvider, stickyModelSelectionByProvider } =
      useComposerDraftStore.getState();
    const lastPicked =
      stickyActiveProvider === null ? null : stickyModelSelectionByProvider[stickyActiveProvider];
    const { selection } = resolveNewThreadModelSelection({
      defaultSelection:
        [projectSettings.defaultModelSelection, isOffered(lastPicked) ? lastPicked : null].find(
          isUsable,
        ) ?? resolveProjectDefaultProviderModelSelection(providers, serverSettings, project.id),
      fallbackSelection: serverSettings.fallbackModelSelection ?? null,
      providers,
      settings: serverSettings,
      projectId: project.id,
      now: Date.now(),
    });
    if (selection === null) {
      report(m(msg("No provider is available for this project.")));
      return null;
    }
    const runtimeMode = usesWorktree ? "approval-required" : projectSettings.defaultRuntimeMode;
    const threadRef = scopeThreadRef(project.environmentId, newThreadId());
    const created = await createThread({
      environmentId: project.environmentId,
      input: {
        threadId: threadRef.threadId,
        projectId: project.id,
        title,
        modelSelection: selection,
        runtimeMode,
        interactionMode: "default",
        // The branch the checkout is on, as a composer records it.
        branch: usesWorktree ? null : ((await localStatus)?.refName ?? null),
        worktreePath: null,
        createdAt: new Date().toISOString(),
      },
    });
    const replyLost =
      created._tag === "Failure" &&
      (isAtomCommandOutcomeUnknown(created) || isAtomCommandInterrupted(created));
    if (created._tag === "Failure" && !replyLost) {
      reportBoardCommandFailure(created, report);
      return null;
    }
    // Kept from here on, whatever fails next: someone may already be using it elsewhere.
    const arrived = await waitForThreadShell(threadRef);
    // Until it arrives here, nothing tells whether someone else has started using it.
    if (!arrived) {
      report(m(msg("It may still appear on the board. Check there before you try again.")));
      return null;
    }
    const used = readThreadShell(threadRef)?.latestUserMessageAt != null;
    return { threadRef, runtimeMode, used };
  };
}
