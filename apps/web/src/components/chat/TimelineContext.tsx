import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type {
  OrchestrationV2ThreadTranscript,
  ThreadContextBlock,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useDeferredValue, useEffect, useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { useQuietThreadProjection } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useAtomCommand } from "~/state/use-atom-command";

type Kind = ThreadContextBlock["kind"];
type Snapshot = { native: boolean; blocks: readonly ThreadContextBlock[] };

function fromTranscript({ items }: OrchestrationV2ThreadTranscript, providerId: string | null) {
  const blocks: ThreadContextBlock[] = [];
  function add(kind: Kind, value: unknown, name?: string | null) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (text) blocks.push({ kind, text, ...(name ? { name } : {}) });
  }
  for (const { item } of items) {
    if (
      item.parentItemId ||
      (providerId && item.providerThreadId && item.providerThreadId !== providerId)
    )
      continue;
    switch (item.type) {
      case "compaction":
        if (item.status === "completed") {
          blocks.length = 0;
          add("summary", item.summary);
        }
        break;
      case "handoff":
        if (item.status === "completed") add("summary", item.summary);
        break;
      case "user_message":
        add("user", item.text);
        break;
      case "assistant_message":
        add("assistant", item.text);
        break;
      case "proposed_plan":
        add("assistant", item.markdown);
        break;
      case "dynamic_tool":
        add("call", item.input, item.toolName);
        add("result", item.output, item.toolName);
        break;
      case "command_execution":
        add("call", item.input);
        add("result", item.output);
        break;
      case "file_change":
        add("call", item.diffStr ?? item.changes ?? item.newStr, item.fileName);
        break;
      case "subagent":
        add("call", item.prompt);
        add("result", item.result);
        break;
      case "web_search":
        add("call", item.patterns);
        break;
      case "file_search":
        add("call", item.pattern);
        break;
    }
  }
  return blocks;
}

const colors = {
  instructions: "bg-violet-500",
  tools: "bg-fuchsia-500",
  user: "bg-sky-500",
  assistant: "bg-teal-500",
  call: "bg-amber-500",
  result: "bg-orange-500",
  summary: "bg-indigo-500",
} satisfies Record<Kind, string>;

function summarize(blocks: Snapshot["blocks"]) {
  const counts = new Map<Kind, number>();
  let total = 0;
  for (const { kind, text } of blocks) {
    let length = 0;
    for (const _char of text) length++;
    total += length;
    counts.set(kind, (counts.get(kind) ?? 0) + length);
  }
  return { total, entries: [...counts].sort((a, b) => b[1] - a[1]) };
}

export default function TimelineContext({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const providerId = projection?.thread.activeProviderThreadId ?? null;
  const provider = projection?.providerThreads.find((t) => t.id === providerId);
  const run = projection?.runs.at(-1);
  const readContext = useAtomCommand(orchestrationEnvironment.threadContext, {
    reportFailure: false,
  });
  const readTranscript = useAtomCommand(orchestrationEnvironment.threadTranscript, {
    reportFailure: false,
  });
  const [revision, refresh] = useState(0);
  const version = JSON.stringify([providerId, run?.id, run?.completedAt != null, revision]);
  const [result, setResult] = useState<{ version: string; snapshot: Snapshot | null }>();
  const loading = result?.version !== version;
  const snapshot = result?.snapshot;
  const load = useStableCallback(async (signal: AbortSignal): Promise<Snapshot | null> => {
    const request = {
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    };
    const native = await readContext(request, { signal });
    if (signal.aborted) return null;
    if (native._tag === "Success" && native.value) {
      return { native: true, blocks: native.value };
    } else {
      const history = await readTranscript(request, { signal });
      if (signal.aborted) return null;
      return history._tag === "Success"
        ? { native: false, blocks: fromTranscript(history.value, providerId) }
        : null;
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the session on open and turn transitions, never on individual token deltas
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal)
      .catch(() => null)
      .then((snapshot) => {
        if (!controller.signal.aborted) setResult({ version, snapshot });
      });
    return () => controller.abort();
  }, [load, version]);

  const usage =
    projection &&
    deriveLatestContextWindowSnapshot(
      projection.visibleTurnItems,
      latestProviderTurnTokenUsage(keptProviderTurns(projection), projection, provider),
      provider,
    );
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto text-xs tabular-nums">
      <div className="flex items-center justify-between gap-1 px-3 py-2">
        <div>
          <div className="font-medium">{gt`Context window`}</div>
          {usage && (
            <div className="mt-1 text-muted-foreground">
              {usage.usedTokens.toLocaleString(locale)}
              {usage.maxTokens ? ` / ${usage.maxTokens.toLocaleString(locale)}` : ""}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          {usage?.usedPercentage != null && (
            <span className="text-lg font-medium">
              {(usage.usedPercentage / 100).toLocaleString(locale, {
                style: "percent",
                maximumFractionDigits: 1,
              })}
            </span>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Refresh`}
            disabled={loading}
            onClick={() => refresh(revision + 1)}
          >
            <RefreshIcon refreshing={loading} />
          </Button>
        </div>
      </div>
      {snapshot === undefined ? (
        <p className="px-3">{gt`Loading…`}</p>
      ) : !snapshot ? (
        <p className="px-3">{gt`Could not load context.`}</p>
      ) : (
        <ContextText snapshot={snapshot} />
      )}
    </div>
  );
}

function ContextText({ snapshot }: { snapshot: Snapshot }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [selected, setSelected] = useState<Kind | null>(null);
  const [query, setQuery] = useState("");
  const filter = useDeferredValue(query.trim().toLowerCase());
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const labels = {
    instructions: gt`Instructions`,
    tools: gt`Tool definitions`,
    user: gt`User`,
    assistant: gt`Assistant`,
    call: gt`Tool calls`,
    result: gt`Tool results`,
    summary: gt`Summary`,
  };
  const { total, entries } = summarize(snapshot.blocks);
  const active = entries.some(([kind]) => kind === selected) ? selected : null;
  const shown = snapshot.blocks
    .map((block, ordinal) => ({ ...block, ordinal }))
    .filter(
      (block) =>
        (!active || block.kind === active) &&
        (!filter ||
          block.text.toLowerCase().includes(filter) ||
          block.name?.toLowerCase().includes(filter)),
    );
  return (
    <>
      <div className="space-y-2 border-t px-3 py-3">
        <p className="leading-relaxed text-muted-foreground">
          {snapshot.native
            ? gt`Recorded session text. Hidden content and images are excluded.`
            : gt`Session unavailable. Showing saved T3 history only.`}
        </p>
        {total > 0 && (
          <>
            <div className="flex justify-between gap-2 font-medium">
              <span>{gt`Share by character count`}</span>
              <span>{total.toLocaleString(locale)}</span>
            </div>
            <div aria-hidden className="flex h-2 overflow-hidden rounded-full">
              {entries.map(([kind, count]) => (
                <span
                  key={kind}
                  className={colors[kind]}
                  style={{ width: `${(100 * count) / total}%` }}
                />
              ))}
            </div>
            <div>
              {entries.map(([kind, count]) => (
                <button
                  type="button"
                  key={kind}
                  aria-pressed={active === kind}
                  onClick={() => setSelected(active === kind ? null : kind)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded px-1 py-1 text-left hover:bg-accent",
                    active === kind && "bg-accent",
                  )}
                >
                  <span className={cn("size-2 shrink-0 rounded-full", colors[kind])} />
                  <span className="flex-1">{labels[kind]}</span>
                  <span className="text-muted-foreground">{count.toLocaleString(locale)}</span>
                  <span className="w-14 text-right font-medium">
                    {(count / total).toLocaleString(locale, {
                      style: "percent",
                      maximumFractionDigits: 1,
                    })}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      {total > 0 && (
        <div className="sticky top-0 z-10 flex items-center gap-1 border-y bg-background px-2 py-2">
          <div className="min-w-0 flex-1">
            <Input
              aria-label={gt`Search context`}
              placeholder={active ? labels[active] : gt`Search context`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={!shown.length}
            aria-label={gt`Copy visible text`}
            onClick={() => copyToClipboard(shown.map((block) => block.text).join("\n\n"))}
          >
            {isCopied ? <CheckIcon /> : <CopyIcon />}
          </Button>
        </div>
      )}
      {!shown.length && (
        <p className="p-3 text-muted-foreground">{total ? gt`No matches` : gt`No context yet.`}</p>
      )}
      {shown.map(({ kind, name, text, ordinal }) => (
        <div
          key={ordinal}
          className="space-y-2 border-b px-3 py-3 [content-visibility:auto] [contain-intrinsic-size:auto_120px]"
        >
          <div className="flex items-center gap-2 font-medium">
            <span className={cn("size-2 shrink-0 rounded-full", colors[kind])} />
            {labels[kind]}
            {name && <span className="truncate font-mono text-muted-foreground">{name}</span>}
          </div>
          <pre className="select-text font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
            {text}
          </pre>
        </div>
      ))}
    </>
  );
}
