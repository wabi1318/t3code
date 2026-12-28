import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  formatWorkingDurationLabel,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { canSnooze, snoozeWakeLabel } from "@t3tools/client-runtime/state/thread-settled";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import {
  AlarmClockOffIcon,
  BookmarkIcon,
  CheckIcon,
  GitBranchIcon,
  PencilLineIcon,
  PlayIcon,
  Undo2Icon,
} from "lucide-react";
import { memo, useState } from "react";

import { useThreadHasUnsentDraft } from "../../composerDraftStore";
import { cn } from "../../lib/utils";
import { useEnvironmentScopeDenied } from "../../state/session";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { ProjectFavicon } from "../ProjectFavicon";
import { resolveWorkingStartedAt } from "../Sidebar.logic";
import type { SnoozePreset } from "../Sidebar.snooze";
import { SnoozeMenuButton, type SidebarProviderEntry } from "../sidebar/SidebarThreadRow";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  isStartableLaterNote,
  threadNotStarted,
  threadPlanReady,
  threadRunFailed,
  type BoardColumn,
} from "./board.logic";

const MINUTE_MS = 60_000;

// A run that stopped for one of these names that reason instead of a plain failure.
const SHOWN_BEFORE_FAILURE: ReadonlySet<ThreadListStatus> = new Set([
  "approval",
  "input",
  "request",
  "limited",
]);

function BoardStatusBadge(props: {
  readonly thread: EnvironmentThreadShell;
  readonly column: BoardColumn;
  readonly now: string;
}) {
  const { thread, column, now } = props;
  const gt = useGT();
  const messages = useMessages();
  if (column === "later") {
    return threadNotStarted(thread) ? (
      <Badge variant="outline" size="sm">
        {gt`Not started`}
      </Badge>
    ) : null;
  }
  if (column === "snoozed") {
    return thread.snoozedUntil === null ? null : (
      <Badge variant="outline" size="sm">
        {gt`Wakes in ${{ time: snoozeWakeLabel(thread.snoozedUntil, { now }, messages) }}`}
      </Badge>
    );
  }
  if (column === "working") {
    const status = resolveThreadListStatus(thread);
    // No updates arrive from a host that is not connected, so a running clock would mislead.
    if (status === "connecting" || status === "reconnecting" || status === "offline") {
      return (
        <Badge variant="outline" size="sm">
          {status === "connecting"
            ? gt`Connecting`
            : status === "reconnecting"
              ? gt`Reconnecting`
              : gt`Offline`}
        </Badge>
      );
    }
    if (status === "waiting") {
      return (
        <Badge size="sm">
          <T>Waiting</T>
        </Badge>
      );
    }
    const startedAt = resolveWorkingStartedAt(thread);
    const startedMs = startedAt === null ? Number.NaN : Date.parse(startedAt);
    return (
      <Badge variant="info" size="sm">
        <span className="tabular-nums">
          {status === "preparing"
            ? gt({ context: "agent run status" })`Starting`
            : Number.isNaN(startedMs)
              ? gt({ context: "agent run status" })`Working`
              : gt`Working ${{ duration: formatWorkingDurationLabel(Date.parse(now) - startedMs, messages) }}`}
        </span>
      </Badge>
    );
  }
  if (column === "needs-action") {
    // Same order as the column: what waits on the user, then why the run stopped.
    const status = resolveThreadListStatus(thread);
    const failed = !SHOWN_BEFORE_FAILURE.has(status) && threadRunFailed(thread);
    return (
      <Badge variant={failed ? "error" : "warning"} size="sm">
        {status === "approval"
          ? gt({ context: "a thread waits for the user to approve an action" })`Approval`
          : status === "input"
            ? gt({ context: "a thread waits for the user to answer a question" })`Input`
            : status === "request"
              ? gt({ context: "a guest sent a message that waits for the owner" })`Guest`
              : status === "limited"
                ? gt`Usage limit`
                : failed
                  ? gt({ context: "agent run status" })`Failed`
                  : threadPlanReady(thread)
                    ? gt`Plan ready`
                    : threadNotStarted(thread)
                      ? gt`Not started`
                      : gt`Needs action`}
      </Badge>
    );
  }
  return (
    <Badge variant="success" size="sm">
      <T>In review</T>
    </Badge>
  );
}

export const BoardThreadCard = memo(function BoardThreadCard(props: {
  readonly thread: EnvironmentThreadShell;
  readonly column: BoardColumn;
  readonly projectLabel: string;
  readonly project: EnvironmentProject | null;
  readonly providerEntry: SidebarProviderEntry | null;
  readonly selected: boolean;
  /** Settling and snoozing fail until the thread's environment has sent its config. */
  readonly configLoaded: boolean;
  /** The current minute, which is all a card's times show. */
  readonly now: string;
  readonly timestampFormat: TimestampFormat;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
  /** For a thread that has not started: only its full view can choose a worktree first. */
  readonly onOpenFull: (threadRef: ScopedThreadRef) => void;
  readonly onSettle: (threadRef: ScopedThreadRef) => void;
  readonly onSnooze: (
    threadRef: ScopedThreadRef,
    preset: Pick<SnoozePreset, "snoozedUntil">,
  ) => void;
  /** Sets the thread aside until the user brings it back. */
  readonly onLater: (threadRef: ScopedThreadRef) => void;
  /** A save for later request for this thread is compacting first. */
  readonly laterPending: boolean;
  readonly onWake: (threadRef: ScopedThreadRef) => void;
  /** Sends a note in Later to its agent. */
  readonly onStart: (threadRef: ScopedThreadRef) => void;
}) {
  const { thread, column, providerEntry, now } = props;
  const gt = useGT();
  const messages = useMessages();
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const hasUnsentDraft = useThreadHasUnsentDraft(threadRef);
  // As in the sidebar: only a refusal hides the actions, so they stay while a host is offline.
  const canOperate =
    !useEnvironmentScopeDenied(thread.environmentId, AuthOrchestrationOperateScope) &&
    props.configLoaded;
  const [snoozeMenuOpen, setSnoozeMenuOpen] = useState(false);
  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
    : thread.modelSelection.model;
  const timestamp = thread.latestUserMessageAt ?? thread.updatedAt;
  // The server refuses to settle a thread that still works, which one with a guest request or
  // one set aside can, or that waits on an approval or a question. A waiting guest request is
  // left alone too, as automatic settling does: settling would hide it.
  const status = resolveThreadListStatus(thread);
  const showSettle =
    canOperate &&
    column !== "working" &&
    column !== "snoozed" &&
    !isThreadWorking(thread) &&
    status !== "approval" &&
    status !== "input" &&
    status !== "request";
  const setAside = column === "later" || column === "snoozed";
  // Offered only if it holds through the whole minute, since the click checks the exact time.
  const minuteEnd = new Date(Date.parse(now) + MINUTE_MS - 1).toISOString();
  const showSnooze =
    canOperate &&
    !setAside &&
    !props.laterPending &&
    canSnooze(thread, { now }) &&
    canSnooze(thread, { now: minuteEnd });
  const wakeLabel = column === "later" ? gt`Move back to the board` : gt`Wake thread`;
  const showStart = canOperate && isStartableLaterNote(thread, { now });

  return (
    <article
      className={cn(
        "relative flex flex-col gap-2 rounded-lg border bg-card p-3 text-card-foreground shadow-xs/5 hover:bg-accent/40",
        props.selected ? "border-primary/60 bg-accent/50" : "border-border",
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {props.project ? (
          <ProjectFavicon project={props.project} className="size-3.5 shrink-0" />
        ) : null}
        <span className="min-w-0 flex-1 truncate">{props.projectLabel}</span>
        <BoardStatusBadge thread={thread} column={column} now={now} />
      </div>
      <button
        type="button"
        aria-current={props.selected || undefined}
        onClick={(event) => {
          // Safari does not focus a clicked button, and the focus returns here later.
          event.currentTarget.focus();
          (threadNotStarted(thread) ? props.onOpenFull : props.onOpen)(threadRef);
        }}
        className="line-clamp-2 text-left text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
      >
        {thread.title}
      </button>
      {hasUnsentDraft || thread.branch ? (
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          {hasUnsentDraft ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-warning-foreground">
              <PencilLineIcon className="size-3" aria-hidden />
              <T>Unsent draft</T>
            </span>
          ) : null}
          {thread.branch ? (
            <span className="inline-flex min-w-0 items-center gap-1 font-mono">
              <GitBranchIcon className="size-3 shrink-0" aria-hidden />
              <span className="truncate">{thread.branch}</span>
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {providerEntry ? (
          <ProviderInstanceIcon
            driverKind={providerEntry.driverKind}
            displayName={providerEntry.displayName}
            accentColor={providerEntry.accentColor}
            acpRegistryAgentId={providerEntry.acpRegistryAgentId}
            acpRegistryIconUrl={providerEntry.acpRegistryIconUrl}
            size="compact"
            iconClassName="opacity-60"
          />
        ) : null}
        <span className="min-w-0 truncate">{modelLabel}</span>
        <span aria-hidden>·</span>
        <span className="shrink-0">
          {formatCompactRelativeTime(timestamp, messages, Date.parse(now)) ||
            gt({ context: "relative time, the moment that just passed" })`now`}
        </span>
        <div className="relative z-10 ml-auto flex h-6 shrink-0 items-center gap-0.5">
          {showStart ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={gt({ context: "sends a saved note to its agent" })`Start`}
                    onClick={() => props.onStart(threadRef)}
                  >
                    <PlayIcon />
                  </Button>
                }
              />
              <TooltipPopup>
                <T context="sends a saved note to its agent">Start</T>
              </TooltipPopup>
            </Tooltip>
          ) : null}
          {setAside && canOperate ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={wakeLabel}
                    onClick={() => props.onWake(threadRef)}
                  >
                    {column === "later" ? <Undo2Icon /> : <AlarmClockOffIcon />}
                  </Button>
                }
              />
              <TooltipPopup>{wakeLabel}</TooltipPopup>
            </Tooltip>
          ) : null}
          {showSnooze ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={gt`Save for later`}
                    onClick={() => props.onLater(threadRef)}
                  >
                    <BookmarkIcon />
                  </Button>
                }
              />
              <TooltipPopup>
                <T>Save for later</T>
              </TooltipPopup>
            </Tooltip>
          ) : null}
          {showSnooze ? (
            <SnoozeMenuButton
              open={snoozeMenuOpen}
              onOpenChange={setSnoozeMenuOpen}
              onSnooze={(preset) => props.onSnooze(threadRef, preset)}
              timestampFormat={props.timestampFormat}
              environmentId={thread.environmentId}
              onDismissWoke={null}
            />
          ) : null}
          {showSettle ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={gt`Settle thread`}
                    onClick={() => props.onSettle(threadRef)}
                  >
                    <CheckIcon />
                  </Button>
                }
              />
              <TooltipPopup>
                <T>Settle thread</T>
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </div>
    </article>
  );
});
