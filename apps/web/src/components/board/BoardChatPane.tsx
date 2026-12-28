import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import { Maximize2Icon, SendHorizontalIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";

import { composerSubmissionIntentForKey } from "../../composer-logic";
import { ComposerHandleContext } from "../../composerHandleContext";
import { useDiffPanelStore } from "../../diffPanelStore";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { isElectron } from "../../env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useClientSettings } from "../../hooks/useSettings";
import {
  useHasSoftwareKeyboard,
  useSoftwareKeyboardOpen,
} from "../../hooks/useSoftwareKeyboardOpen";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { environmentUnreachableAtom } from "../../state/presentation";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatView from "../ChatView";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { closeThreadFindIn } from "../chat/threadFindStore";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { threadNotStarted, type BoardStartProject, type BoardStartTarget } from "./board.logic";
import { boardChatDrafts } from "./boardDrafts";
import type { BoardChatStart } from "./useStartBoardChat";

function BoardPaneFrame(props: {
  readonly title: string;
  readonly actions?: ReactNode;
  readonly onClose: () => void;
  /** Runs once the pane is gone, if nothing else took the focus it held. */
  readonly onClosed: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  // An event, not a dependency: a new callback must not take the focus out of the chat again.
  const onClosed = useEffectEvent(props.onClosed);
  const paneRef = useRef<HTMLElement>(null);
  // Matches the classes below: under this width the pane lies over the board.
  const coversBoard = useMediaQuery("max-md");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus lives in the DOM, and a pane that covers the board has to take it
  useEffect(() => {
    if (coversBoard) paneRef.current?.focus();
  }, [coversBoard]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus lives in the DOM: the closing pane drops it, and focus that already went somewhere else stays there
  useEffect(
    () => () => {
      if (document.activeElement === document.body) onClosed();
    },
    [],
  );
  return (
    <aside
      ref={paneRef}
      tabIndex={-1}
      data-side-chat-pane
      aria-label={gt`Board chat`}
      className="flex min-h-0 w-[clamp(360px,38vw,640px)] shrink-0 flex-col border-l border-border bg-background outline-none max-md:absolute max-md:inset-0 max-md:z-20 max-md:w-full"
    >
      <div
        className={cn(
          // Full width on phones, where the floating sidebar trigger sits over its left edge.
          "flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 border-b border-border pr-2 pl-3 max-md:pl-(--workspace-titlebar-content-left)",
          // The pane takes the window's right edge from the board header, so it keeps clear of
          // the window controls drawn over the titlebar.
          isElectron && "drag-region wco:pr-(--workspace-native-controls-inset)",
        )}
      >
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{props.title}</span>
        {props.actions}
        <Button variant="ghost" size="icon-xs" aria-label={gt`Close chat`} onClick={props.onClose}>
          <XIcon />
        </Button>
      </div>
      {props.children}
    </aside>
  );
}

/** A thread's chat beside the board, with a way to its full view. */
export function BoardChatPane(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
  readonly onClosed: () => void;
}) {
  const { threadRef } = props;
  const { environmentId, threadId } = threadRef;
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const shell = useQuietThreadShell(threadRef);
  const snapshotLoaded = useEnvironmentShellHasSnapshot(environmentId);
  const unreachable = useAtomValue(environmentUnreachableAtom(environmentId));
  const openFullThread = () =>
    navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the panel store lives outside React, and a file, preview, or side chat the chat opens in the thread's panel shows only in its full view
  useEffect(() => {
    const ref = scopeThreadRef(environmentId, threadId);
    const threadKey = scopedThreadKey(ref);
    const unsubscribe = useRightPanelStore.subscribe((state, previous) => {
      const panel = state.byThreadKey[threadKey];
      // A link that looks its target up first only marks the action; leaving then would drop
      // the result, so the panel itself has to change.
      const opened =
        panel?.isOpen === true &&
        panel !== previous.byThreadKey[threadKey] &&
        state.userActionRevisionByThreadKey[threadKey] !==
          previous.userActionRevisionByThreadKey[threadKey];
      if (!opened) return;
      void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
    });
    return () => {
      unsubscribe();
      // As when a side chat's tab closes: a find bar left open would outlive the pane.
      closeThreadFindIn(threadKey);
    };
  }, [environmentId, threadId, navigate]);
  // The board has no panel or terminal drawer, so these land in the thread's own full view.
  const parentPanel: SideChatParentPanel = {
    hostRef: threadRef,
    // Opening the panel is what leads to the full view, as for anything else the chat opens there.
    openToolDiff: (target) => {
      useDiffPanelStore.getState().selectToolCall(threadRef, target);
      useRightPanelStore.getState().open(threadRef, "diff");
    },
    // The terminal lives in the full view, so the command travels on the clipboard.
    runShellCommand: (command) => {
      // Leaving now, not once the copy settles: a late move would pull the user back here.
      void openFullThread();
      void writeTextToClipboard(command)
        .then((copied) => copied === true)
        .catch(() => false)
        .then((copied) => {
          toastManager.add({
            type: "info",
            title: m(msg("Opened the thread in full view")),
            description: copied
              ? m(msg("Copied the command. Paste it into the thread's terminal."))
              : m(msg`Run this in the thread's terminal: ${{ command }}`),
          });
        });
    },
  };

  return (
    <BoardPaneFrame
      title={shell?.title ?? gt({ context: "fallback title of a conversation" })`Chat`}
      onClose={props.onClose}
      onClosed={props.onClosed}
      actions={
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Open full thread`}
          onClick={() => void openFullThread()}
        >
          <Maximize2Icon />
        </Button>
      }
    >
      {shell === null ? (
        unreachable ? (
          <p className="p-3 text-xs text-muted-foreground">
            <T>This thread is on an environment this app is not connected to.</T>
          </p>
        ) : snapshotLoaded ? (
          // The board loads only recent threads, so this may be an older one, not a deleted one.
          <p className="p-3 text-xs text-muted-foreground">
            <T>This thread is not loaded here. Open the full thread to see it.</T>
          </p>
        ) : null
      ) : threadNotStarted(shell) ? (
        // As for its card: only the full view can choose a worktree before the first message.
        <p className="p-3 text-xs text-muted-foreground">
          <T>This thread has not started. Open the full thread to send its first message.</T>
        </p>
      ) : (
        // Shortcuts meant for a thread that fills the page stand down; the pane keeps its own.
        <BackgroundThreadContext value>
          <ComposerHandleContext value={null}>
            <ChatView
              environmentId={environmentId}
              threadId={threadId}
              routeKind="server"
              embedded={parentPanel}
            />
          </ComposerHandleContext>
        </BackgroundThreadContext>
      )}
    </BoardPaneFrame>
  );
}

/** Asks the first question of a board chat; the thread starts with it. */
export function BoardNewChatPane(props: {
  /** Where the chat would start, with the project under the name the board shows. */
  readonly target: BoardStartTarget<BoardStartProject>;
  /** Which draft the box holds; null while the board points at no project. */
  readonly draftKey: string | null;
  /** Null when the chat could not start, which keeps the text. */
  readonly onSend: (text: string) => Promise<BoardChatStart | null>;
  /** Runs with the started chat while this box is still open; otherwise it waits on the board. */
  readonly onStarted: (threadRef: ScopedThreadRef) => void;
  /** Runs with a chat whose first message did not go out, while this box is still open. */
  readonly onUnsent: (threadRef: ScopedThreadRef) => void;
  /** Takes the text to a new thread's own composer, which sets up the worktree it needs. True once there. */
  readonly onNeedsWorktree: (text: string) => Promise<boolean>;
  readonly onClose: () => void;
  readonly onClosed: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { target, draftKey } = props;
  const { text, submitting } = boardChatDrafts.useDraft(draftKey);
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const isSoftwareKeyboardOpen = useSoftwareKeyboardOpen();
  const hasSoftwareKeyboard = useHasSoftwareKeyboard();
  const targetProject = "project" in target ? target.project : null;
  const canSend = target._tag === "ready" && draftKey !== null && text.trim() !== "" && !submitting;
  const openRef = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a send can outlive the box, and only unmounting tells it that the user moved on; focus lives in the DOM
  useEffect(() => {
    openRef.current = true;
    // Opened by its button, the box takes the typing. On a phone the pane itself has the focus.
    if (document.activeElement?.hasAttribute("data-opens-board-chat")) {
      formRef.current?.querySelector("textarea")?.focus();
    }
    return () => {
      openRef.current = false;
    };
  }, []);
  const send = (openStarted: boolean) => {
    if (draftKey === null) return;
    void boardChatDrafts.submit(draftKey, async (sentText) => {
      const start = await props.onSend(sentText);
      if (start === null) return false;
      if (start._tag === "started") {
        if (!openRef.current) return start.textKept;
        // An unsent message's thread opens in full, where its composer can send it again.
        if (!start.sent) props.onUnsent(start.threadRef);
        else if (openStarted) props.onStarted(start.threadRef);
        return start.textKept;
      }
      // The text waits in the box for someone who moved on, or who asked to stay on the board.
      if (!openRef.current) return false;
      if (!openStarted) {
        toastManager.add({
          type: "info",
          title: m(msg("This project's new threads start in a worktree")),
          description: m(msg("Press Send to open a new thread with your text.")),
        });
        return false;
      }
      return props.onNeedsWorktree(sentText);
    });
  };
  return (
    <BoardPaneFrame title={gt`Board chat`} onClose={props.onClose} onClosed={props.onClosed}>
      <form
        ref={formRef}
        className="flex flex-col gap-2 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) send(true);
        }}
      >
        <p className="text-xs text-muted-foreground">
          {target._tag === "no-project"
            ? gt`Add a project to start a board chat.`
            : target._tag === "unavailable"
              ? gt`This project cannot take new threads here.`
              : target._tag === "forbidden"
                ? gt`You cannot start threads in ${{ project: target.project.label }}.`
                : target._tag === "offline"
                  ? gt`${{ project: target.project.label }} is not connected right now.`
                  : gt`Ask about your threads. The chat runs in ${{ project: target.project.label }}.`}
        </p>
        <Textarea
          value={text}
          // With no project to type for, only text that has to be cleared can be edited.
          disabled={draftKey === null || (targetProject === null && text === "")}
          // Read-only, not disabled, so the box keeps the focus.
          readOnly={submitting}
          aria-busy={submitting}
          placeholder={gt`What needs my attention?`}
          aria-label={gt`Board chat message`}
          onChange={(event) => {
            if (draftKey === null) return;
            boardChatDrafts.type(draftKey, targetProject?.key ?? null, event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            // The same keys as any new thread, so Enter adds a line where the user chose that.
            const intent = composerSubmissionIntentForKey({
              event: event.nativeEvent,
              keybindings,
              context: { editableFocus: true },
              isSoftwareKeyboardOpen,
              hasSoftwareKeyboard,
              isDraftThread: true,
              sendShortcut,
              prompt: text,
            });
            if (intent === null) return;
            event.preventDefault();
            // Sent in the background, the chat waits on the board and the box takes another.
            if (canSend) send(intent !== "background");
          }}
        />
        <Button type="submit" size="sm" disabled={!canSend} className="self-end">
          <SendHorizontalIcon />
          <T>Send</T>
        </Button>
      </form>
    </BoardPaneFrame>
  );
}
