import { useAtomValue } from "@effect/atom-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope, type EnvironmentId } from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentScope } from "../../state/session";
import { formatElapsedDurationLabel } from "../../timestampFormat";
import { openPullRequestExternally } from "../pullRequest/OpenThreadPullRequestDialog";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  parseSidebarProgressFeed,
  resolveSidebarProgressFeedPath,
  type SidebarProgressFeedItem,
  type SidebarProgressFeedState,
  type SidebarProgressFeedView,
} from "./SidebarProgressFeed.logic";

const PROGRESS_FEED_EXPANDED_KEY = "t3code:sidebar:progress-feed-expanded";
const PROGRESS_FEED_REFRESH_MS = 10_000;
// resolveReadTarget reads ~/ and absolute paths directly; cwd only satisfies the input and scopes network paths.
const PROGRESS_FEED_READ_CWD = "/";

type FeedState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly view: SidebarProgressFeedView }
  | { readonly status: "error" };

const STATE_DOT: Readonly<Record<SidebarProgressFeedState, string>> = {
  working: "bg-info",
  you: "bg-warning",
  stopped: "bg-destructive",
  done: "bg-success",
};

const STATE_FILL: Readonly<Record<SidebarProgressFeedState, string>> = {
  working: "bg-info",
  you: "bg-warning",
  stopped: "bg-destructive",
  done: "bg-success",
};

const STATE_CARD: Readonly<Record<SidebarProgressFeedState, string>> = {
  working: "border-sidebar-border/60 bg-sidebar-control-surface/60",
  you: "border-warning/30 bg-warning/12",
  stopped: "border-destructive/30 bg-destructive/12",
  done: "border-sidebar-border/60 bg-sidebar-control-surface/60",
};

async function readProgressFeed(
  environmentId: EnvironmentId,
  path: string,
  signal: AbortSignal,
): Promise<SidebarProgressFeedView | null> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.readFile({
      environmentId,
      input: { cwd: PROGRESS_FEED_READ_CWD, relativePath: path },
    }),
    {
      label: "Read sidebar progress feed",
      reportFailure: false,
      reportDefect: false,
      refresh: true,
      signal,
    },
  );
  if (result._tag === "Failure" || result.value.truncated) return null;
  let data: unknown;
  try {
    data = JSON.parse(result.value.contents);
  } catch {
    return null;
  }
  return parseSidebarProgressFeed(data);
}

export function SidebarProgressFeed() {
  const rawPath = useClientSettings((settings) => settings.sidebarProgressFeedPath);
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const path = resolveSidebarProgressFeedPath(rawPath);
  if (path === null || environmentId === null || !canRead) return null;
  return (
    <SidebarProgressFeedContent
      key={`${environmentId}:${path}`}
      environmentId={environmentId}
      path={path}
    />
  );
}

function SidebarProgressFeedContent({
  environmentId,
  path,
}: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [expanded, setExpanded] = useLocalStorage(PROGRESS_FEED_EXPANDED_KEY, true, Schema.Boolean);
  const [state, setState] = useState<FeedState>({ status: "loading" });
  const requestController = useRef<AbortController | null>(null);
  const requestId = useRef(0);
  const mounted = useRef(false);
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);

  const applyRead = (view: SidebarProgressFeedView | null) => {
    setState((current) => {
      if (view === null) return current.status === "error" ? current : { status: "error" };
      if (current.status === "ready" && Equal.equals(current.view, view)) return current;
      return { status: "ready", view };
    });
  };

  const refreshFeed = () => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return false;
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    const currentRequestId = ++requestId.current;
    void readProgressFeed(environmentId, path, controller.signal).then(
      (view) => {
        if (controller.signal.aborted || currentRequestId !== requestId.current) return;
        applyRead(view);
      },
      () => {
        if (controller.signal.aborted || currentRequestId !== requestId.current) return;
        applyRead(null);
      },
    );
    return true;
  };

  useLiveRefresh(refreshFeed, {
    key: `sidebar-progress-feed:${environmentId}:${path}`,
    intervalMs: PROGRESS_FEED_REFRESH_MS,
    refreshOnShow: true,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight feed request when the section unmounts, skipping StrictMode's replay
  useEffect(() => {
    mounted.current = true;
    return () => {
      const controller = requestController.current;
      mounted.current = false;
      queueMicrotask(() => {
        if (mounted.current) return;
        requestId.current += 1;
        controller?.abort();
      });
    };
  }, []);

  const view = state.status === "ready" ? state.view : null;
  const items = view?.items ?? [];
  const youCount = items.reduce((count, item) => count + (item.state === "you" ? 1 : 0), 0);
  const stoppedCount = items.reduce((count, item) => count + (item.state === "stopped" ? 1 : 0), 0);

  return (
    <section aria-label={gt`Progress`} className="flex min-w-0 flex-col">
      <CollapsibleSectionHeader
        expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        tone="muted"
        accessory={
          youCount > 0 || stoppedCount > 0 ? (
            <span className="flex shrink-0 items-center gap-2 text-2xs font-normal">
              {youCount > 0 ? (
                <span className="inline-flex items-center gap-1 text-warning-foreground">
                  <span aria-hidden className={cn("size-1.5 rounded-full", STATE_DOT.you)} />
                  {gt`You`}
                  <span className="tabular-nums">{youCount}</span>
                </span>
              ) : null}
              {stoppedCount > 0 ? (
                <span className="inline-flex items-center gap-1 text-destructive-foreground">
                  <span aria-hidden className={cn("size-1.5 rounded-full", STATE_DOT.stopped)} />
                  {gt`Stopped`}
                  <span className="tabular-nums">{stoppedCount}</span>
                </span>
              ) : null}
            </span>
          ) : null
        }
      >
        {gt`Progress`}
      </CollapsibleSectionHeader>
      {expanded ? (
        state.status === "loading" ? null : state.status === "error" ? (
          <p className="px-2 pb-1 text-xs text-sidebar-muted-foreground">
            <T>Can't read the progress feed</T>
          </p>
        ) : state.view.items.length === 0 ? (
          <p className="px-2 pb-1 text-xs text-sidebar-muted-foreground">
            <T>Nothing in progress</T>
          </p>
        ) : (
          <ul className="mt-1 flex max-h-[min(16rem,35vh)] flex-col gap-1 overflow-y-auto overscroll-contain px-0.5 pb-1">
            {state.view.items.map((item) => (
              <SidebarProgressFeedItemRow
                key={item.id}
                item={item}
                steps={state.view.steps}
                nowMs={nowMs}
                messages={messages}
              />
            ))}
          </ul>
        )
      ) : null}
    </section>
  );
}

function SidebarProgressFeedItemRow({
  item,
  steps,
  nowMs,
  messages,
}: {
  readonly item: SidebarProgressFeedItem;
  readonly steps: ReadonlyArray<string>;
  readonly nowMs: number;
  readonly messages: ReturnType<typeof useMessages>;
}) {
  const elapsed =
    item.since === null ? "" : formatElapsedDurationLabel(item.since, nowMs, messages);
  const stageName = steps[item.step] ?? "";
  const url = item.url;
  const interactiveClassName = cn(
    "group/progress-item flex w-full min-w-0 flex-col gap-1.5 rounded-lg border px-2 py-1.5 text-left text-sidebar-foreground outline-none transition-colors duration-300 ease-out motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    STATE_CARD[item.state],
    url !== null && "cursor-pointer hover:border-sidebar-foreground/30",
  );
  const content = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", STATE_DOT[item.state])} />
        <SharedTooltipTrigger
          render={
            <span className="min-w-0 flex-1 truncate text-xs font-medium group-hover/progress-item:underline" />
          }
          label={item.title}
        >
          {item.title}
        </SharedTooltipTrigger>
        {elapsed ? (
          <span className="shrink-0 text-2xs tabular-nums text-sidebar-muted-foreground">
            {elapsed}
          </span>
        ) : null}
      </span>
      <span aria-hidden className="flex h-1 w-full items-center gap-0.5">
        {steps.map((stepName, position) => {
          const filled = position <= item.step;
          return (
            <span
              // oxlint-disable-next-line react/no-array-index-key -- step names can repeat; positions identify the bar's segments
              key={position}
              className="relative h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-sidebar-border/60"
            >
              <span
                className={cn(
                  "absolute inset-0 origin-left rounded-full transition-transform duration-300 ease-out motion-reduce:transition-none rtl:origin-right",
                  filled ? "scale-x-100" : "scale-x-0",
                  position < item.step
                    ? "bg-success/60"
                    : position === item.step
                      ? STATE_FILL[item.state]
                      : null,
                )}
              />
            </span>
          );
        })}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-2xs leading-4">
        <SharedTooltipTrigger
          render={<span className="min-w-0 shrink truncate font-medium text-sidebar-foreground" />}
          label={stageName}
        >
          {stageName}
        </SharedTooltipTrigger>
        {item.detail ? (
          <SharedTooltipTrigger
            render={<span className="min-w-0 flex-1 truncate text-sidebar-muted-foreground" />}
            label={item.detail}
          >
            {item.detail}
          </SharedTooltipTrigger>
        ) : null}
      </span>
    </>
  );

  return (
    <li className="min-w-0">
      {url !== null ? (
        <button
          type="button"
          className={interactiveClassName}
          onClick={() => void openPullRequestExternally(url)}
        >
          {content}
        </button>
      ) : (
        <div className={interactiveClassName}>{content}</div>
      )}
    </li>
  );
}
