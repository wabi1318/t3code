import { GTProvider, useGT, useLocale, useMessages } from "gt-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleIcon,
  CircleSlashIcon,
  CircleXIcon,
} from "lucide-react";
import { lazy, Suspense, useState, type ReactNode } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useThreadStatus, useTimelineVisibleTurnItems } from "~/state/entities";
import { formatDayAwareTimestamp, formatShortTimestamp } from "~/timestampFormat";
import { Spinner } from "../ui/spinner";

import {
  projectThreadTimeline,
  toThreadTimelineItem,
  type WorkTimelineNode,
  type WorkTimelineStatus,
  type ThreadTimelineItem,
} from "./WorkTimelinePanel.logic";

const TimelineMetrics = lazy(() => import("./TimelineMetrics"));
const TimelineContext = lazy(() => import("./TimelineContext"));

type TimelineTab = "tasks" | "metrics" | "context";

export function WorkTimelinePanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
}) {
  const gt = useGT();
  const items = useTimelineVisibleTurnItems(props.visible ? props.threadRef : null);
  const detailStatus = useThreadStatus(props.visible ? props.threadRef : null);
  if (
    props.visible &&
    items.length === 0 &&
    (detailStatus === "empty" || detailStatus === "synchronizing")
  ) {
    return (
      <WorkTimelineFrame>
        <TimelineNotice title={gt`Loading timeline…`} />
      </WorkTimelineFrame>
    );
  }
  return (
    <WorkTimelineBody
      items={items.map(({ item, visibility }) => toThreadTimelineItem(item, visibility))}
      context={
        props.visible && (
          <Suspense fallback={<TimelineNotice title={gt`Loading…`} />}>
            <TimelineContext key={scopedThreadKey(props.threadRef)} threadRef={props.threadRef} />
          </Suspense>
        )
      }
      metrics={
        props.visible && (
          <Suspense fallback={<TimelineNotice title={gt`Loading…`} />}>
            <TimelineMetrics key={scopedThreadKey(props.threadRef)} threadRef={props.threadRef} />
          </Suspense>
        )
      }
    />
  );
}

export function WorkTimelineBody(props: {
  readonly items: readonly ThreadTimelineItem[];
  readonly metrics?: ReactNode;
  readonly context?: ReactNode;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [tab, setTab] = useState<TimelineTab>("tasks");
  const tabs = (
    <div
      className="flex shrink-0 flex-wrap gap-1 border-b px-2 py-1"
      role="tablist"
      aria-label={gt`Timeline sections`}
    >
      <TimelineTabButton selected={tab === "tasks"} onClick={() => setTab("tasks")}>
        {gt`Task tree`}
      </TimelineTabButton>
      {props.metrics && (
        <TimelineTabButton selected={tab === "metrics"} onClick={() => setTab("metrics")}>
          {gt`Metrics`}
        </TimelineTabButton>
      )}
      {props.context && (
        <TimelineTabButton selected={tab === "context"} onClick={() => setTab("context")}>
          {gt`Ctx`}
        </TimelineTabButton>
      )}
    </div>
  );
  return (
    <WorkTimelineFrame>
      <GTProvider locale={tab === "tasks" ? "ja" : locale}>
        <TimelineReady items={props.items} showTasks={tab === "tasks"} tabs={tabs} />
      </GTProvider>
      {tab === "context" && props.context}
      {tab === "metrics" && props.metrics}
    </WorkTimelineFrame>
  );
}

function WorkTimelineFrame(props: { readonly children: ReactNode }) {
  const gt = useGT();
  return (
    <section aria-label={gt`Timeline`} className="flex min-h-0 flex-1 flex-col">
      {props.children}
    </section>
  );
}

function TimelineReady(props: {
  readonly items: readonly ThreadTimelineItem[];
  readonly showTasks: boolean;
  readonly tabs: ReactNode;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const snapshot = projectThreadTimeline(props.items, resolve);
  const activity = activitySummary(snapshot.nodes, gt);
  return (
    <>
      {(snapshot.updatedAt || activity) && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 text-xs text-muted-foreground">
          {snapshot.updatedAt && (
            <span>{gt`Updated ${{ time: formatDayAwareTimestamp(snapshot.updatedAt, timestampFormat, undefined, undefined, resolve) }}`}</span>
          )}
          {activity && <span>{activity}</span>}
        </div>
      )}
      {props.tabs}
      {props.showTasks && (
        <div
          lang="ja"
          className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-3"
        >
          <TaskTree nodes={snapshot.nodes} />
        </div>
      )}
    </>
  );
}

function activitySummary(
  nodes: readonly WorkTimelineNode[],
  gt: ReturnType<typeof useGT>,
): string | null {
  const counted = nodes.filter((node) => !node.compact);
  const running = counted.filter((node) => node.status === "in_progress").length;
  const stopped = counted.filter((node) => node.status === "stopped").length;
  const parts = [
    running > 0 ? gt`${{ count: running }} running` : null,
    stopped > 0 ? gt`${{ count: stopped }} stopped` : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function TaskTree(props: { readonly nodes: readonly WorkTimelineNode[] }) {
  const gt = useGT();
  if (props.nodes.length === 0) {
    return <p className="text-sm text-muted-foreground">{gt`No tasks yet.`}</p>;
  }
  return (
    <ol>
      {props.nodes.map((node, index) => (
        <li key={node.id} data-depth={node.depth} data-concurrent={node.concurrent}>
          <TaskRow
            node={node}
            guides={guideColumns(props.nodes, index)}
            connectDown={hasNestedChild(props.nodes, index)}
          />
        </li>
      ))}
    </ol>
  );
}

function TaskRow(props: {
  readonly node: WorkTimelineNode;
  readonly guides: readonly { readonly id: string; readonly continues: boolean }[];
  readonly connectDown: boolean;
}) {
  const { node } = props;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const when = formatSpan(node, timestampFormat);
  const [commandOpen, setCommandOpen] = useState(false);
  const command = node.command ?? "";
  const expandable = command.length > 40;
  const body = (
    <>
      <div className="flex min-w-0 items-baseline gap-2">
        {expandable ? (
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 translate-y-px text-muted-foreground",
              commandOpen && "rotate-90",
            )}
          />
        ) : null}
        {node.compact ? null : (
          <span className={cn("shrink-0 text-xs", statusClass(node.status))}>
            {node.statusLabel}
          </span>
        )}
        <span
          className={cn(
            "min-w-0 flex-1 break-words",
            node.compact ? "text-xs text-muted-foreground" : "text-sm text-foreground",
          )}
        >
          {node.title}
        </span>
        {when ? (
          <time
            dateTime={node.startedAt}
            className="shrink-0 text-xs tabular-nums text-muted-foreground"
          >
            {when}
          </time>
        ) : null}
      </div>
      {command ? (
        <p
          className={cn(
            "mt-0.5 font-mono text-2xs leading-snug text-muted-foreground",
            expandable && !commandOpen ? "truncate" : "break-words whitespace-pre-wrap",
          )}
        >
          {command}
        </p>
      ) : node.note ? (
        <p className="mt-0.5 text-xs break-words text-muted-foreground">{node.note}</p>
      ) : null}
    </>
  );
  return (
    <div className="flex min-w-0 items-stretch">
      <ConcurrentRail role={node.concurrent} />
      {props.guides.map((guide) => (
        <span key={guide.id} aria-hidden className="relative w-4 shrink-0">
          <span
            className={cn(
              "absolute left-1/2 w-px -translate-x-1/2 bg-border",
              guide.continues ? "inset-y-0" : "top-0 h-3.5",
            )}
          />
          {guide.id === props.guides.at(-1)?.id ? (
            <span className="absolute top-3.5 left-1/2 h-px w-1/2 bg-border" />
          ) : null}
        </span>
      ))}
      <span className="relative flex w-5 shrink-0 justify-center">
        {props.connectDown ? (
          <span
            aria-hidden
            className="absolute top-3.5 bottom-0 left-1/2 w-px -translate-x-1/2 bg-border"
          />
        ) : null}
        <span className="relative z-10 mt-1.5 bg-background">
          <StatusIcon status={node.status} label={node.statusLabel} />
        </span>
      </span>
      {expandable ? (
        <button
          type="button"
          className="min-w-0 flex-1 py-1 text-left"
          aria-expanded={commandOpen}
          onClick={() => setCommandOpen((open) => !open)}
        >
          {body}
        </button>
      ) : (
        <div className={cn("min-w-0 flex-1 py-1", node.compact && "py-0.5")}>{body}</div>
      )}
    </div>
  );
}

function ConcurrentRail(props: { readonly role: WorkTimelineNode["concurrent"] }) {
  if (props.role === undefined) return <span aria-hidden className="w-3 shrink-0" />;
  const vertical =
    props.role === "first"
      ? "top-3.5 bottom-0"
      : props.role === "last"
        ? "top-0 h-3.5"
        : "inset-y-0";
  return (
    <span aria-hidden className="relative w-3 shrink-0">
      <span className={cn("absolute left-1/2 w-px -translate-x-1/2 bg-border", vertical)} />
      {props.role === "mid" ? null : (
        <span className="absolute top-3.5 left-1/2 h-px w-1/2 bg-border" />
      )}
    </span>
  );
}

function formatSpan(node: WorkTimelineNode, timestampFormat: TimestampFormat): string {
  if (node.compact || node.startedAt === undefined) return "";
  const start = formatShortTimestamp(node.startedAt, timestampFormat);
  if (node.completedAt === undefined) return start;
  const end = formatShortTimestamp(node.completedAt, timestampFormat);
  return end === start ? start : `${start}–${end}`;
}

function guideColumns(
  nodes: readonly WorkTimelineNode[],
  index: number,
): readonly { readonly id: string; readonly continues: boolean }[] {
  const depth = nodes[index]?.depth ?? 0;
  return Array.from({ length: depth }, (_, level) => ({
    id: `level-${level}`,
    continues: guideContinues(nodes, index, level),
  }));
}

function guideContinues(nodes: readonly WorkTimelineNode[], index: number, level: number): boolean {
  for (let next = index + 1; next < nodes.length; next += 1) {
    const depth = nodes[next]?.depth ?? 0;
    if (depth <= level) return false;
    if (depth === level + 1) return true;
  }
  return false;
}

function hasNestedChild(nodes: readonly WorkTimelineNode[], index: number): boolean {
  const depth = nodes[index]?.depth ?? 0;
  const next = nodes[index + 1];
  return next !== undefined && next.depth > depth;
}

const STATUS_ICONS = {
  pending: { Icon: CircleIcon, tone: "text-muted-foreground" },
  completed: { Icon: CircleCheckIcon, tone: "text-success" },
  failed: { Icon: CircleXIcon, tone: "text-destructive" },
  stopped: { Icon: CircleSlashIcon, tone: "text-warning" },
} satisfies Record<Exclude<WorkTimelineStatus, "in_progress">, unknown>;

function StatusIcon(props: { readonly status: WorkTimelineStatus; readonly label: string }) {
  if (props.status === "in_progress") {
    return (
      <span className="text-primary">
        <Spinner size="sm" role="img" aria-label={props.label} />
      </span>
    );
  }
  const { Icon, tone } = STATUS_ICONS[props.status];
  return <Icon role="img" aria-label={props.label} className={cn("size-3.5", tone)} />;
}

function statusClass(status: WorkTimelineStatus): string {
  if (status === "in_progress") return "text-primary";
  if (status === "failed" || status === "stopped") return "text-warning";
  return "text-muted-foreground";
}

function TimelineTabButton(props: {
  readonly selected: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={props.selected}
      onClick={props.onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-(--control-radius) px-2 text-sm",
        props.selected ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60",
      )}
    >
      {props.children}
    </button>
  );
}

function TimelineNotice(props: { readonly title: string }) {
  return <p className="min-h-0 flex-1 px-3 py-4 text-sm text-foreground">{props.title}</p>;
}
