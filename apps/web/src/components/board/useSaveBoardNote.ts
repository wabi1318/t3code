import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/client-runtime/state/thread-settled";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, useMessages } from "gt-react";

import { threadEnvironment } from "../../state/threads";
import {
  threadTriagePermitted,
  useOrchestrationCommand,
} from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";
import { fillEmptyComposer, useCreateBoardThread } from "./useCreateBoardThread";

/**
 * Keeps `text` as a thread set aside for later in `project`. Nothing runs: the text names the
 * thread and waits in its composer on this device, ready to send once the user opens it. The
 * title holds the whole note, not a short seed, because it is the only copy other devices get.
 */
export function useSaveBoardNote() {
  const m = useMessages();
  function toastSaveFailure(description?: string) {
    toastManager.add({
      type: "error",
      title: m(msg("Could not save the note")),
      ...(description === undefined ? {} : { description }),
    });
  }

  const createBoardThread = useCreateBoardThread();
  const snoozeThread = useOrchestrationCommand(
    threadEnvironment.snooze,
    { reportFailure: false },
    threadTriagePermitted,
  );

  const save = async (
    project: EnvironmentProject,
    text: string,
  ): Promise<ScopedThreadRef | null> => {
    const created = await createBoardThread(project, text, toastSaveFailure, "supervise");
    if (created === null || created === "worktree") return null;
    const { threadRef } = created;
    // The note is its title. Work already under way in it is neither snoozed nor drafted over.
    if (created.used) return threadRef;
    const snoozed = await snoozeThread({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, snoozedUntil: INDEFINITE_SNOOZE_UNTIL },
    });
    fillEmptyComposer(threadRef, text);
    if (snoozed._tag === "Failure") {
      // The note exists either way, so saving it again would only write it twice.
      toastManager.add({
        type: "warning",
        title: m(msg("The note was saved, but it may not be in Later")),
        description: m(msg("If its card is not under Later, choose Save for later on it.")),
      });
    }
    return threadRef;
  };

  return (project: EnvironmentProject, text: string): Promise<ScopedThreadRef | null> =>
    save(project, text).catch((error: unknown) => {
      toastSaveFailure(error instanceof Error ? error.message : undefined);
      return null;
    });
}
