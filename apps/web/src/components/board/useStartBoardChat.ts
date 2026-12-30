import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, useMessages } from "gt-react";

import { newMessageId } from "~/lib/utils";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";
import {
  fillEmptyComposer,
  reportBoardCommandFailure,
  useCreateBoardThread,
} from "./useCreateBoardThread";

/** Where a board chat went: a thread of its own, or not, since it needs a worktree first. */
export type BoardChatStart =
  | {
      readonly _tag: "started";
      readonly threadRef: ScopedThreadRef;
      /** False when the message may be lost and its thread's composer holds another draft. */
      readonly textKept: boolean;
      /** False when the message was refused or may be lost, so the text sits in the composer. */
      readonly sent: boolean;
    }
  | { readonly _tag: "worktree" };

/**
 * Starts a thread in `project` with `text` as its first message. The thread exists only once
 * there is something to put in it.
 */
export function useStartBoardChat() {
  const m = useMessages();
  function toastStartFailure(description?: string) {
    toastManager.add({
      type: "error",
      title: m(msg("Could not start a board chat")),
      ...(description === undefined ? {} : { description }),
    });
  }

  const createBoardThread = useCreateBoardThread();
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  const start = async (
    project: EnvironmentProject,
    text: string,
  ): Promise<BoardChatStart | null> => {
    const created = await createBoardThread(
      project,
      // The server's placeholder title, in English everywhere: it gives way to a generated one.
      "New thread",
      toastStartFailure,
      "decline",
    );
    if (created === null) return null;
    if (created === "worktree") return { _tag: "worktree" };
    if (created.used) {
      toastStartFailure(m(msg("Someone started that thread from another device first.")));
      return null;
    }
    const { threadRef, runtimeMode } = created;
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
      // The server may have taken the message even so, and a second thread could run the request
      // twice. The text moves to this thread's composer, where it shows whether it arrived.
      const kept = fillEmptyComposer(threadRef, text);
      if (!isAtomCommandOutcomeUnknown(turn) && !isAtomCommandInterrupted(turn)) {
        reportBoardCommandFailure(turn, toastStartFailure);
        return { _tag: "started", threadRef, textKept: kept, sent: false };
      }
      toastManager.add({
        type: "warning",
        title: m(msg("The message may not have been sent")),
        description: kept
          ? m(msg("It waits in the thread's composer. Check the thread before sending it again."))
          : m(msg("Check the thread before sending it again.")),
      });
      return { _tag: "started", threadRef, textKept: kept, sent: false };
    }
    return { _tag: "started", threadRef, textKept: true, sent: true };
  };

  return (project: EnvironmentProject, text: string): Promise<BoardChatStart | null> =>
    start(project, text).catch((error: unknown) => {
      toastStartFailure(error instanceof Error ? error.message : undefined);
      return null;
    });
}
