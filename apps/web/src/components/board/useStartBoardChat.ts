import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  type RuntimeMode,
  type ScopedThreadRef,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveNewThreadEnvMode, resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { msg } from "gt-react";
import { useRef } from "react";

import { m } from "~/i18n/messages";
import { newMessageId, newThreadId } from "~/lib/utils";
import { readSavedT3ProjectFile } from "../../lib/t3ProjectFileDefaults";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShells, waitForThreadShell } from "../../state/entities";
import { readUnloadedThreadCount } from "../../state/olderSettledShelf";
import { environmentSummaries } from "../../state/presentation";
import { environmentServerConfigsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";

/**
 * A new thread's first message sets up its worktree, and the board's pane cannot. In a project
 * whose new threads get one, the chat starts Supervised so nothing changes the checkout unasked.
 */
async function resolveBoardChatRuntimeMode(input: {
  readonly project: EnvironmentProject;
  readonly serverSettings: ServerSettings;
  readonly newProjectsRoot: string | null | undefined;
  readonly defaultRuntimeMode: RuntimeMode;
}): Promise<RuntimeMode> {
  const { project, serverSettings } = input;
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
  // A project file that could not be read may ask for a worktree, so the chat asks first.
  if (needsProjectFile && (!connected || projectFile?._tag === "unreadable")) {
    return "approval-required";
  }
  const envMode = resolveNewThreadEnvMode({
    projectSettings: resolveProjectSettings(
      serverSettings,
      project.id,
      project,
      projectFile?._tag === "found" ? projectFile.file : null,
    ),
    workspaceRoot: project.workspaceRoot,
    newProjectsRoot: input.newProjectsRoot,
    projectHasThreads:
      readThreadShells().some(
        (thread) =>
          thread.environmentId === project.environmentId && thread.projectId === project.id,
      ) ||
      readUnloadedThreadCount([{ environmentId: project.environmentId, id: project.id }], []) > 0,
  });
  return envMode === "worktree" ? "approval-required" : input.defaultRuntimeMode;
}

function toastStartFailure(description?: string) {
  toastManager.add({
    type: "error",
    title: m(msg("Could not start a board chat")),
    ...(description === undefined ? {} : { description }),
  });
}

function toastCommandFailure<A, E>(result: AtomCommandResult<A, E>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastStartFailure(error instanceof Error ? error.message : undefined);
}

/**
 * Starts a thread in `project` with `text` as its first message. The thread exists only once
 * there is something in it, so a board chat never leaves an empty thread behind.
 */
export function useStartBoardChat() {
  const pendingRef = useRef(false);
  const createThread = useOrchestrationCommand(threadEnvironment.create, { reportFailure: false });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });

  const start = async (
    project: EnvironmentProject,
    text: string,
  ): Promise<ScopedThreadRef | null> => {
    const config = appAtomRegistry.get(environmentServerConfigsAtom).get(project.environmentId);
    const serverSettings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
    const providers = config?.providers ?? [];
    const projectSettings = resolveProjectSettings(serverSettings, project.id, project).settings;
    const { selection } = resolveNewThreadModelSelection({
      defaultSelection:
        projectSettings.defaultModelSelection ??
        resolveProjectDefaultProviderModelSelection(providers, serverSettings, project.id),
      fallbackSelection: serverSettings.fallbackModelSelection ?? null,
      providers,
      settings: serverSettings,
      projectId: project.id,
      now: Date.now(),
    });
    if (selection === null) {
      toastStartFailure(m(msg("No provider is available for this project.")));
      return null;
    }
    const runtimeMode = await resolveBoardChatRuntimeMode({
      project,
      serverSettings,
      newProjectsRoot: config?.newProjectsRoot,
      defaultRuntimeMode: projectSettings.defaultRuntimeMode,
    });
    const threadRef = scopeThreadRef(project.environmentId, newThreadId());
    const created = await createThread({
      environmentId: project.environmentId,
      input: {
        threadId: threadRef.threadId,
        projectId: project.id,
        // oxlint-disable-next-line t3code/no-untranslated-copy -- the server's placeholder title, replaced by one generated from the first message
        title: "New thread",
        modelSelection: selection,
        runtimeMode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: new Date().toISOString(),
      },
    });
    if (created._tag === "Failure") {
      toastCommandFailure(created);
      return null;
    }
    // Only this call's own thread, before any message lands in it.
    const discard = () =>
      void deleteThread({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, onlyIfUnused: true },
      });
    if (!(await waitForThreadShell(threadRef))) {
      discard();
      toastStartFailure(m(msg("The thread was created, but it did not reach this client.")));
      return null;
    }
    const turn = await startThreadTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        titleSeed: deriveThreadTitleSeed({ text, attachments: [] }, m),
        runtimeMode,
        interactionMode: "default",
        createdAt: new Date().toISOString(),
      },
    });
    if (turn._tag === "Failure") {
      discard();
      toastCommandFailure(turn);
      return null;
    }
    return threadRef;
  };

  return async (project: EnvironmentProject, text: string): Promise<ScopedThreadRef | null> => {
    if (pendingRef.current) return null;
    pendingRef.current = true;
    return start(project, text)
      .catch((error: unknown) => {
        toastStartFailure(error instanceof Error ? error.message : undefined);
        return null;
      })
      .finally(() => {
        pendingRef.current = false;
      });
  };
}
