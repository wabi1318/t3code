import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT } from "gt-react";
import { Maximize2Icon, SendHorizontalIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { m } from "~/i18n/messages";
import { useDiffPanelStore } from "../../diffPanelStore";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { isElectron } from "../../env";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatView from "../ChatView";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

function BoardPaneFrame(props: {
  readonly title: string;
  readonly actions?: ReactNode;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <aside
      data-side-chat-pane
      aria-label={gt("Board chat")}
      className="flex min-h-0 w-[clamp(360px,38vw,640px)] shrink-0 flex-col border-l border-border bg-background max-md:absolute max-md:inset-0 max-md:z-20 max-md:w-full"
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
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={gt("Close chat")}
          onClick={props.onClose}
        >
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
}) {
  const { threadRef } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const shell = useQuietThreadShell(threadRef);
  const snapshotLoaded = useEnvironmentShellHasSnapshot(threadRef.environmentId);
  const openFullThread = () =>
    navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  // The board has no panel or terminal drawer, so these land in the thread's own full view.
  const parentPanel: SideChatParentPanel = {
    hostRef: threadRef,
    openToolDiff: (target) => {
      useDiffPanelStore.getState().selectToolCall(threadRef, target);
      useRightPanelStore.getState().open(threadRef, "diff");
      void openFullThread();
    },
    // The terminal lives in the full view, so the command travels on the clipboard.
    runShellCommand: (command) => {
      void writeTextToClipboard(command)
        .then((copied) => copied === true)
        .catch(() => false)
        .then((copied) => {
          void openFullThread();
          toastManager.add({
            type: "info",
            title: m(msg("Opened the thread in full view")),
            description: copied
              ? m(msg("Copied the command. Paste it into the thread's terminal."))
              : m(msg("Run this in the thread's terminal: {command}", { command })),
          });
        });
    },
  };

  return (
    <BoardPaneFrame
      title={shell?.title ?? gt("Chat", { $context: "fallback title of a conversation" })}
      onClose={props.onClose}
      actions={
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={gt("Open full thread")}
          onClick={() => void openFullThread()}
        >
          <Maximize2Icon />
        </Button>
      }
    >
      {shell === null ? (
        snapshotLoaded ? (
          // The board loads only recent threads, so this may be an older one, not a deleted one.
          <p className="p-3 text-xs text-muted-foreground">
            <T>This thread is not loaded here. Open the full thread to see it.</T>
          </p>
        ) : null
      ) : (
        <ChatView
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          routeKind="server"
          embedded={parentPanel}
        />
      )}
    </BoardPaneFrame>
  );
}

/** Asks the first question of a board chat; the thread starts with it. */
export function BoardNewChatPane(props: {
  readonly projectLabel: string | null;
  readonly canStart: boolean;
  readonly sending: boolean;
  /** Resolves true once the chat started, which clears the box. */
  readonly onSend: (text: string) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  // Kept here, not in the board, so typing does not re-render every card.
  const [text, setText] = useState("");
  const canSend =
    props.projectLabel !== null && props.canStart && text.trim() !== "" && !props.sending;
  const send = () =>
    void props.onSend(text).then((sent) => {
      if (sent) setText("");
    });
  return (
    <BoardPaneFrame title={gt("Board chat")} onClose={props.onClose}>
      <form
        className="flex flex-col gap-2 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) send();
        }}
      >
        <p className="text-xs text-muted-foreground">
          {props.projectLabel === null
            ? gt("Add a project to start a board chat.")
            : !props.canStart
              ? gt("You cannot start threads in {project}.", { project: props.projectLabel })
              : gt("Ask about your threads. The chat runs in {project}.", {
                  project: props.projectLabel,
                })}
        </p>
        <Textarea
          value={text}
          disabled={props.sending}
          placeholder={gt("What needs my attention?")}
          aria-label={gt("Board chat message")}
          onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (canSend) send();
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
