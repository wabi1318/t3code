import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  formatWorkingDurationLabel,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { canSnooze, snoozeWakeLabel } from "@t3tools/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import { AlarmClockOffIcon, CheckIcon, GitBranchIcon, PencilLineIcon } from "lucide-react";
import { memo, useState } from "react";

import { useThreadHasUnsentDraft } from "../../composerDraftStore";
import { cn } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  resolveSidebarThreadStatus,
  resolveWorkingStartedAt,
  type SidebarThreadStatus,
} from "../Sidebar.logic";
import type { SnoozePreset } from "../Sidebar.snooze";
import { SnoozeMenuButton, type SidebarProviderEntry } from "../sidebar/SidebarThreadRow";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { threadPlanReady, threadRunFailed, type BoardColumn } from "./board.logic";

// A run that stopped for one of these names that reason instead of a plain failure.
const SHOWN_BEFORE_FAILURE: ReadonlySet<SidebarThreadStatus> = new Set([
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
  if (column === "snoozed") {
    return thread.snoozedUntil === null ? null : (
      <Badge variant="outline" size="sm">
        {gt("Wakes in {time}", { time: snoozeWakeLabel(thread.snoozedUntil, { now }, messages) })}
      </Badge>
    );
  }
  if (column === "working") {
    const status = resolveSidebarThreadStatus(thread);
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
            ? gt("Starting", { $context: "agent run status" })
            : Number.isNaN(startedMs)
              ? gt("Working", { $context: "agent run status" })
              : gt("Working {duration}", {
                  duration: formatWorkingDurationLabel(Date.parse(now) - startedMs, messages),
                })}
        </span>
      </Badge>
    );
  }
  if (column === "needs-action") {
    // Same order as the column: what waits on the user, then why the run stopped.
    const status = resolveSidebarThreadStatus(thread);
    const failed = !SHOWN_BEFORE_FAILURE.has(status) && threadRunFailed(thread);
    return (
      <Badge variant={failed ? "error" : "warning"} size="sm">
        {status === "approval"
          ? gt("Approval", { $context: "a thread waits for the user to approve an action" })
          : status === "input"
            ? gt("Input", { $context: "a thread waits for the user to answer a question" })
            : status === "request"
              ? gt("Guest", { $context: "a guest sent a message that waits for the owner" })
              : status === "limited"
                ? gt("Usage limit")
                : failed
                  ? gt("Failed", { $context: "agent run status" })
                  : threadPlanReady(thread)
                    ? gt("Plan ready")
                    : gt("Needs action")}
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
  /** When the board last sorted its threads; it moves on with the minute and each snooze wake. */
  readonly now: string;
  readonly timestampFormat: TimestampFormat;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
  readonly onSettle: (threadRef: ScopedThreadRef) => void;
  readonly onSnooze: (
    threadRef: ScopedThreadRef,
    preset: Pick<SnoozePreset, "snoozedUntil">,
  ) => void;
  readonly onWake: (threadRef: ScopedThreadRef) => void;
}) {
  const { thread, column, providerEntry, now } = props;
  const gt = useGT();
  const messages = useMessages();
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const hasUnsentDraft = useThreadHasUnsentDraft(threadRef);
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const [snoozeMenuOpen, setSnoozeMenuOpen] = useState(false);
  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
    : thread.modelSelection.model;
  const timestamp = thread.latestUserMessageAt ?? thread.updatedAt;
  const showSettle = canOperate && (column === "review" || column === "needs-action");
  const showSnooze = canOperate && column !== "snoozed" && canSnooze(thread, { now });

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
        onClick={() => props.onOpen(threadRef)}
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
          {formatRelativeTimeLabel(timestamp, Date.parse(now), messages) ||
            gt("now", { $context: "relative time, the moment that just passed" })}
        </span>
        <div className="relative z-10 ml-auto flex h-6 shrink-0 items-center gap-0.5">
          {column === "snoozed" && canOperate ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={gt("Wake thread")}
                    onClick={() => props.onWake(threadRef)}
                  >
                    <AlarmClockOffIcon />
                  </Button>
                }
              />
              <TooltipPopup>
                <T>Wake thread</T>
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
            />
          ) : null}
          {showSettle ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={gt("Settle thread")}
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
