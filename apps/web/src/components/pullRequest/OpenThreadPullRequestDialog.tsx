import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Atom from "effect/reactivity/Atom";
import {
  sourceControlClients,
  UNKNOWN_SOURCE_CONTROL_CLIENT,
} from "@t3tools/client-runtime/source-control-clients";
import { ExternalLinkIcon } from "lucide-react";
import { getMessages, msg, T, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { threadPopoutWindow } from "~/threadPopoutStore";
import { registerChatOverlay } from "../chat/threadOverlayRetention";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { PullRequestGlyph } from "./pullRequestIcons";
import { PULL_REQUEST_ROW_NUMBER_CLASS, PullRequestRowGlyph } from "./PullRequestListRow";
import { resolvePullRequestState } from "./pullRequestPresentation";
import type { ThreadOpenPullRequestOption } from "./threadPullRequestPicker.logic";

interface OpenThreadPullRequestDialogState {
  readonly threadKey: string | null;
  readonly pullRequests: ReadonlyArray<ThreadOpenPullRequestOption>;
  readonly key: number;
}

const openThreadPullRequestDialogAtom = Atom.make<OpenThreadPullRequestDialogState | null>(
  null,
).pipe(Atom.keepAlive, Atom.withLabel("pull-requests:open-thread-pr-dialog"));

registerChatOverlay((shown) => {
  const entry = appAtomRegistry.get(openThreadPullRequestDialogAtom);
  if (entry !== null && (entry.threadKey === null || !shown(entry.threadKey))) {
    appAtomRegistry.set(openThreadPullRequestDialogAtom, null);
  }
});

export function closeOpenThreadPullRequestDialog(): void {
  appAtomRegistry.set(openThreadPullRequestDialogAtom, null);
}

export async function openPullRequestExternally(url: string): Promise<void> {
  const api = readLocalApi();
  if (!api) return;
  try {
    await api.shell.openExternal(url);
  } catch (error) {
    console.error(error);
    const m = await getMessages();
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Unable to open pull request link")),
        description: error instanceof Error ? error.message : m(msg("An error occurred.")),
      }),
    );
  }
}

export function triggerOpenThreadPullRequests(input: {
  readonly threadKey: string | null;
  readonly pullRequests: ReadonlyArray<ThreadOpenPullRequestOption>;
}): "empty" | "opened" | "picker" {
  if (input.pullRequests.length === 0) {
    void getMessages().then((m) =>
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: m(msg("No pull request in this thread")),
        }),
      ),
    );
    return "empty";
  }
  if (input.pullRequests.length === 1) {
    void openPullRequestExternally(input.pullRequests[0]!.url);
    return "opened";
  }
  appAtomRegistry.set(openThreadPullRequestDialogAtom, {
    threadKey: input.threadKey,
    pullRequests: input.pullRequests,
    key: Date.now(),
  });
  return "picker";
}

export function OpenThreadPullRequestDialogHost() {
  const state = useAtomValue(openThreadPullRequestDialogAtom);
  const view = useOwnerWindow();
  if (state === null) return null;
  const threadRef = state.threadKey === null ? null : parseScopedThreadKey(state.threadKey);
  if ((threadRef === null ? window : (threadPopoutWindow(threadRef) ?? window)) !== view)
    return null;
  return (
    <OpenThreadPullRequestDialog
      key={state.key}
      pullRequests={state.pullRequests}
      onClose={closeOpenThreadPullRequestDialog}
    />
  );
}

function OpenThreadPullRequestDialog({
  pullRequests,
  onClose,
}: {
  readonly pullRequests: ReadonlyArray<ThreadOpenPullRequestOption>;
  readonly onClose: () => void;
}) {
  const resolve = useMessages();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const focusIndex = (nextIndex: number) => {
    const count = pullRequests.length;
    if (count === 0) return;
    const bounded = ((nextIndex % count) + count) % count;
    setSelectedIndex(bounded);
    itemRefs.current[bounded]?.focus();
  };

  const selectPullRequest = (pr: ThreadOpenPullRequestOption) => {
    onClose();
    void openPullRequestExternally(pr.url);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup
        initialFocus={() => {
          itemRefs.current[0]?.focus();
          return false;
        }}
      >
        <DialogHeader>
          <DialogTitle>
            <T>Open pull request</T>
          </DialogTitle>
          <DialogDescription>
            <T>Choose which pull request from this thread to open in your browser.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div
            className="flex flex-col gap-1"
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                focusIndex(selectedIndex + 1);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                focusIndex(selectedIndex - 1);
              } else if (event.key === "Home") {
                event.preventDefault();
                focusIndex(0);
              } else if (event.key === "End") {
                event.preventDefault();
                focusIndex(pullRequests.length - 1);
              }
            }}
          >
            {pullRequests.map((pr, index) => {
              const host = sourceControlClients.findByChangeRequestUrl(pr.url);
              const hostLabel = host && host !== UNKNOWN_SOURCE_CONTROL_CLIENT ? host.label : null;
              const stateLabel =
                pr.state === null
                  ? null
                  : resolvePullRequestState({ state: pr.state, isDraft: pr.isDraft }, resolve)
                      .label;
              const primaryText = pr.title ?? pr.repository ?? pr.url;
              const metaParts = [
                pr.repository && pr.repository !== primaryText ? pr.repository : null,
                hostLabel,
                stateLabel,
              ].filter((part): part is string => part !== null);
              const selected = index === selectedIndex;

              return (
                <button
                  key={pr.key}
                  ref={(node) => {
                    itemRefs.current[index] = node;
                  }}
                  type="button"
                  data-selected={selected ? "true" : undefined}
                  onMouseEnter={() => setSelectedIndex(index)}
                  onFocus={() => setSelectedIndex(index)}
                  onClick={() => selectPullRequest(pr)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none",
                    selected
                      ? "border-border bg-accent/70 text-foreground"
                      : "border-transparent text-foreground hover:bg-accent/50",
                  )}
                >
                  {pr.state !== null ? (
                    <PullRequestRowGlyph state={pr.state} isDraft={pr.isDraft} />
                  ) : (
                    <PullRequestGlyph.pullRequest
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className={PULL_REQUEST_ROW_NUMBER_CLASS}>#{pr.number}</span>
                      <span className="min-w-0 truncate text-sm font-medium">{primaryText}</span>
                    </span>
                    {metaParts.length > 0 ? (
                      <span className="block truncate text-xs text-muted-foreground">
                        {metaParts.join(" · ")}
                      </span>
                    ) : null}
                  </span>
                  <ExternalLinkIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                </button>
              );
            })}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
