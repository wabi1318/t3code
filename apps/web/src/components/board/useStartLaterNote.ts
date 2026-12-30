import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { resolveUnstartedThreadModelSelection } from "@t3tools/client-runtime/state/unstarted-thread-model";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { msg, useMessages } from "gt-react";

import { newMessageId } from "~/lib/utils";
import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type ComposerThreadDraftState,
} from "../../composerDraftStore";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readProject, readThreadShell } from "../../state/entities";
import { environmentServerConfigsAtom } from "../../state/server";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { vcsEnvironment } from "../../state/vcs";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { ensureWorktreeLayoutApproved } from "../../worktreeLayoutApproval";
import { readWorktreeBaseBranch } from "../../worktreeRepositoryChoiceStore";
import { toastManager } from "../ui/toast";
import { buildLaterNoteStartInput, isStartableLaterNote, threadNotStarted } from "./board.logic";
import {
  GIT_STATUS_WAIT_MS,
  newThreadsUseWorktree,
  reportBoardCommandFailure,
} from "./useCreateBoardThread";

// Shared by the board and the sidebar. A sent note keeps its key until its first message shows,
// so another click before then does not send it again.
const startedNoteKeys = new Set<string>();

function releaseStartedNoteKey(key: string, threadRef: ScopedThreadRef) {
  const hasStarted = () => {
    const thread = readThreadShell(threadRef);
    return thread === null || !threadNotStarted(thread);
  };
  if (hasStarted()) {
    startedNoteKeys.delete(key);
    return;
  }
  let released = false;
  let unsubscribe = () => {};
  const release = () => {
    if (released) return;
    released = true;
    unsubscribe();
    startedNoteKeys.delete(key);
  };
  unsubscribe = appAtomRegistry.subscribe(
    environmentThreadShells.threadShellAtom(threadRef),
    (thread) => {
      if (thread === null || !threadNotStarted(thread)) release();
    },
  );
  // A thread can start between the read and the subscription.
  if (hasStarted()) release();
}

/** Whether a draft is empty, holds just the note, or holds user edits to send instead. */
export function resolveLaterNoteDraftState(
  draft: ComposerThreadDraftState | null,
  note: string,
): "none" | "note" | "edited" {
  if (draft === null) return "none";
  // Opening the thread leaves these unset; only a pick in its composer writes them.
  if (
    draft.modelSelectionExplicit === true ||
    draft.runtimeMode !== null ||
    draft.interactionMode !== null
  ) {
    return "edited";
  }
  if (!composerDraftHasUserContent(draft)) return "none";
  return draft.prompt.trim() === note.trim() &&
    !composerDraftHasUserContent({ ...draft, prompt: "" })
    ? "note"
    : "edited";
}

/** Whether this device's composer for the thread is empty, holds just the note, or holds edits. */
function readNoteDraft(threadRef: ScopedThreadRef, note: string): "none" | "note" | "edited" {
  return resolveLaterNoteDraftState(
    useComposerDraftStore.getState().getComposerDraft(threadRef),
    note,
  );
}

function toastStartFailure(m: ReturnType<typeof useMessages>, description?: string) {
  toastManager.add({
    type: "error",
    title: m(msg("Could not start the note")),
    ...(description === undefined ? {} : { description }),
  });
}

/**
 * Sends a Later note to its agent: the note becomes the thread's first message, in a new worktree
 * when the project's new threads start in one, as its composer would send it. Text the user typed
 * over the note on this device is theirs to send, so that thread opens instead.
 */
export function useStartLaterNote() {
  const m = useMessages();
  const toastStartFailureFor = (description?: string) => toastStartFailure(m, description);

  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const refreshLocalStatus = useAtomCommand(vcsEnvironment.refreshLocalStatusForPicker, {
    reportFailure: false,
  });
  /** Resolves to whether the note was sent, not sent, or may still have been sent. */
  const start = async (
    threadRef: ScopedThreadRef,
    openThread: () => void,
  ): Promise<"sent" | "unsent" | "uncertain"> => {
    const thread = readThreadShell(threadRef);
    if (thread === null || !isStartableLaterNote(thread, { now: new Date().toISOString() })) {
      return "unsent";
    }
    if (readNoteDraft(threadRef, thread.title) === "edited") {
      openThread();
      return "unsent";
    }
    const project = readProject(scopeProjectRef(thread.environmentId, thread.projectId));
    const config = appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId);
    if (project === null || config === undefined) {
      toastStartFailureFor(
        m(msg("This project's environment has not finished loading. Try again in a moment.")),
      );
      return "unsent";
    }
    const { settings: serverSettings, providers } = config;
    const projectSettings = resolveProjectSettings(serverSettings, project.id, project).settings;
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
    const checkout = await localStatus;
    const worktree = !usesWorktree
      ? null
      : checkout?.isRepo === false
        ? {
            projectCwd: project.workspaceRoot,
            // As a composer sends it: a plain folder's repositories start from the base it remembers.
            plainProjectBaseBranch: readWorktreeBaseBranch(project),
            startFromOrigin: projectSettings.newWorktreesStartFromOrigin,
          }
        : checkout?.isRepo === true && checkout.refName
          ? {
              projectCwd: project.workspaceRoot,
              baseBranch: checkout.refName,
              startFromOrigin: projectSettings.newWorktreesStartFromOrigin,
            }
          : null;
    if (usesWorktree && worktree === null) {
      toastStartFailureFor(m(msg("Select a base branch before sending in New worktree mode.")));
      openThread();
      return "unsent";
    }
    if (usesWorktree) {
      const approval = await ensureWorktreeLayoutApproved({
        environmentId: project.environmentId,
        projectId: project.id,
        projectTitle: project.title,
      });
      if (approval.status === "cancelled") return "unsent";
      if (approval.status === "blocked") {
        toastStartFailureFor(approval.message);
        return "unsent";
      }
    }
    // The waits above give another device, or this composer, time to send or change the note.
    const current = readThreadShell(threadRef);
    if (current === null || !isStartableLaterNote(current, { now: new Date().toISOString() })) {
      return "unsent";
    }
    const draft = readNoteDraft(threadRef, current.title);
    if (draft === "edited") {
      openThread();
      return "unsent";
    }
    const modelSelection = resolveUnstartedThreadModelSelection(current, providers, () =>
      resolveProjectDefaultProviderModelSelection(providers, serverSettings, project.id),
    );
    const input = buildLaterNoteStartInput(current, {
      messageId: newMessageId(),
      createdAt: new Date().toISOString(),
      modelSelection,
      // A note waiting in a worktree project works in its folder only until it starts.
      runtimeMode: usesWorktree ? projectSettings.defaultRuntimeMode : current.runtimeMode,
      worktree,
    });
    const result = await startTurn({ environmentId: current.environmentId, input });
    const draftAfterStart = readNoteDraft(threadRef, current.title);
    if (result._tag === "Failure") {
      if (isAtomCommandOutcomeUnknown(result) || isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "warning",
          title: m(msg("The message may not have been sent")),
          description:
            draftAfterStart === "edited"
              ? m(msg("Check the thread before sending it again."))
              : m(
                  msg(
                    "Press Start again to retry safely. A note that was already sent will not be sent twice.",
                  ),
                ),
        });
        return "uncertain";
      }
      reportBoardCommandFailure(result, toastStartFailureFor);
      return "unsent";
    }
    // The note was put in this device's composer when it was saved; it is sent now.
    if (draftAfterStart === "note") {
      useComposerDraftStore.getState().clearComposerContent(threadRef);
    }
    return "sent";
  };

  return (threadRef: ScopedThreadRef, openThread: () => void): void => {
    const key = scopedThreadKey(threadRef);
    if (startedNoteKeys.has(key)) return;
    startedNoteKeys.add(key);
    void start(threadRef, openThread).then(
      (outcome) => {
        // A retry sends the same command, which the server replays if the first attempt landed.
        if (outcome !== "sent") {
          startedNoteKeys.delete(key);
          return;
        }
        releaseStartedNoteKey(key, threadRef);
      },
      (error: unknown) => {
        startedNoteKeys.delete(key);
        toastStartFailureFor(error instanceof Error ? error.message : undefined);
      },
    );
  };
}
