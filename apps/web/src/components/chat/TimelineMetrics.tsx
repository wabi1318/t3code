import { toServerClock } from "@t3tools/client-runtime/clock";
import { useNowSecond } from "~/hooks/useNowSecond";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { useQuietThreadProjection, useThreadHistory } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { timelineCost, timelineMetrics } from "./TimelineMetrics.logic";

function Meter({
  share,
  color,
  track = "bg-muted",
}: {
  share: number;
  color: string;
  track?: string;
}) {
  return (
    <div aria-hidden className={cn("h-1.5 overflow-hidden rounded-full", track)}>
      <div className={cn("h-full rounded-full", color)} style={{ width: `${share * 100}%` }} />
    </div>
  );
}

function Value({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="flex items-center gap-1.5 text-muted-foreground">
        {color && <span aria-hidden className={cn("size-2 shrink-0 rounded-sm", color)} />}
        {label}
      </dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}

/** Loads older history, or the work folded under one anchor the metrics have not counted yet. */
function useThreadHistoryLoader(threadRef: ScopedThreadRef) {
  const gt = useGT();
  const history = useThreadHistory(threadRef);
  const run = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = async (workAnchorId?: string) => {
    if (inFlight.current || history.loading) return false;
    inFlight.current = true;
    setPending(true);
    setFailed(false);
    const result = await run({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, ...(workAnchorId ? { workAnchorId } : {}) },
    });
    inFlight.current = false;
    setPending(false);
    setFailed(result._tag === "Failure" || result.value._tag === "error");
    return result._tag === "Success" && result.value._tag === "loaded";
  };
  return {
    load,
    hasMore: history.hasMoreHistory,
    loading: pending || history.loading,
    error: failed ? gt`Could not load history. Try again.` : history.error,
  };
}

export default function TimelineMetrics({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const history = useThreadHistoryLoader(threadRef);
  const [scope, setScope] = useState("");
  if (!projection) return null;
  const data = timelineMetrics(projection, scope);
  const { tokens, selected, anchor } = data;
  const number = (n: number | null) => (n === null ? "–" : n.toLocaleString(locale));
  const percent = (n: number | null) =>
    n === null ? "–" : n.toLocaleString(locale, { style: "percent", maximumFractionDigits: 1 });
  const rate = data.scored ? data.passed / data.scored : null;
  const all = gt`All loaded turns`;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col text-xs tabular-nums">
      <div className="border-b px-3 py-2">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Select value={selected?.id ?? ""} onValueChange={(value) => setScope(value ?? "")}>
              <SelectTrigger size="compact" aria-label={gt`Metrics`}>
                <SelectValue>
                  {selected ? gt`Turn ${{ number: selected.ordinal }}` : all}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                <SelectItem value="">{all}</SelectItem>
                {data.runs.toReversed().map((run) => (
                  <SelectItem key={run.id} value={run.id}>
                    <span className="block max-w-72 truncate">
                      {gt`Turn ${{ number: run.ordinal }}`} ·{" "}
                      {data.prompts.get(run.id) || run.modelSelection.model}
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          {data.live && (
            <span role="status" className="flex items-center gap-1.5 text-muted-foreground">
              <span className="size-1.5 rounded-full bg-success" />
              {gt`In progress`}
            </span>
          )}
        </div>
        {selected && (
          <p className="mt-1 truncate text-muted-foreground">
            {data.prompts.get(selected.id) || selected.modelSelection.model}
          </p>
        )}
      </div>
      <div key={selected?.id} className="min-h-0 flex-1 divide-y overflow-y-auto px-3">
        {(anchor || history.hasMore || history.error) && (
          <div className="flex flex-wrap items-center gap-1 py-2">
            {anchor && (
              <Button
                variant="outline"
                size="micro"
                disabled={history.loading}
                onClick={() => void history.load(anchor)}
              >{gt`Load grouped work`}</Button>
            )}
            {history.hasMore && (
              <Button
                variant="outline"
                size="micro"
                disabled={history.loading}
                onClick={() => void history.load()}
              >{gt`Load older records`}</Button>
            )}
            {history.error && (
              <p role="alert" className="text-destructive">
                {history.error}
              </p>
            )}
          </div>
        )}
        {!data.turns ? (
          <p className="py-3 text-muted-foreground">{gt`No records yet.`}</p>
        ) : (
          <>
            <dl className="grid grid-cols-3 gap-2 py-3">
              {[
                [gt`Turns`, number(data.turns)],
                [
                  gt`LLM round trips`,
                  tokens.incompleteTrips && tokens.trips !== null
                    ? `≥${number(tokens.trips)}`
                    : number(tokens.trips),
                ],
                [gt`Tool calls`, anchor ? `≥${number(data.tools)}` : number(data.tools)],
              ].map(([label, value]) => (
                <div key={label} className="flex flex-col-reverse justify-end gap-0.5">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-lg font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
            <section className="space-y-2 py-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="font-medium">{gt`Pass rate`}</h3>
                <div className="flex items-baseline gap-2">
                  {data.scored > 0 && (
                    <span className="text-muted-foreground">
                      {data.passed} / {data.scored}
                    </span>
                  )}
                  <strong className="text-sm">{percent(rate)}</strong>
                </div>
              </div>
              {rate !== null && <Meter share={rate} color="bg-success" />}
              <p className="text-muted-foreground">
                {rate !== null
                  ? gt`Each detected check must pass on its last run. Unverified turns are excluded.`
                  : data.checks.length === 0
                    ? gt`No checks detected in the loaded work.`
                    : data.live
                      ? gt`Pass rate updates when the turn ends.`
                      : gt`No turn has a complete set of check results.`}
              </p>
              {data.checks.length > 0 && (
                <details>
                  <summary className="cursor-pointer font-medium">
                    {gt`Checks`} ({data.checks.length})
                  </summary>
                  <ul className="mt-2 space-y-1.5">
                    {data.checks.toReversed().map(({ ordinal, command, passed }) => (
                      <li
                        key={JSON.stringify([ordinal, command])}
                        className="flex items-baseline gap-2"
                      >
                        <span className="shrink-0 text-muted-foreground">#{ordinal}</span>
                        <code className="min-w-0 flex-1 break-all">{command}</code>
                        <span
                          className={cn(
                            "shrink-0",
                            passed === null
                              ? "text-muted-foreground"
                              : passed
                                ? "text-success"
                                : "text-destructive",
                          )}
                        >
                          {passed === null ? "–" : passed ? gt`Passed` : gt`Failed`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
            <section className="space-y-2 py-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="font-medium">{gt`Tokens`}</h3>
                <span>
                  {gt`Cache hit rate`}{" "}
                  <strong className="ml-1 text-sm">{percent(tokens.hit)}</strong>
                </span>
              </div>
              <dl className="space-y-1.5">
                <Value label={gt`Input including cache`} value={number(tokens.input)} />
                <div className="space-y-1.5 border-l pl-3">
                  <Value label={gt`Cache read`} value={number(tokens.read)} />
                  <Value label={gt`Cache write`} value={number(tokens.write)} />
                </div>
                <Value label={gt`Output`} value={number(tokens.output)} />
                {tokens.first !== undefined &&
                  tokens.last !== undefined &&
                  (data.turns > 1 || (tokens.trips ?? 0) > 1) && (
                    <Value
                      label={gt`First → last input`}
                      value={`${number(tokens.first)} → ${number(tokens.last)}`}
                    />
                  )}
              </dl>
              <TokenCost threadRef={threadRef} tokens={tokens} />
              {tokens.partial && (
                <p className="text-muted-foreground">{gt`Usage is incomplete. Only reported values are shown.`}</p>
              )}
            </section>
            {data.clocks.length ? (
              <LiveTiming data={data} threadRef={threadRef} />
            ) : (
              <Timing data={data} now={0} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

type Metrics = ReturnType<typeof timelineMetrics>;

function TokenCost({
  threadRef,
  tokens,
}: {
  threadRef: ScopedThreadRef;
  tokens: Metrics["tokens"];
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { environmentId } = threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const { models } = tokens;
  const { data: rates } = useEnvironmentQuery(
    canRead && models.length && models.length <= 128
      ? serverEnvironment.usageModelRates({ environmentId, input: { models } })
      : null,
  );
  const cost = rates && timelineCost(tokens, rates);
  const missing = rates && models.find((model) => !rates.some((rate) => rate.model === model));
  const total = (tokens.input ?? 0) + (tokens.output ?? 0);
  return (
    <>
      <dl className="space-y-1.5">
        <Value
          label={gt`Estimated cost (base rates)`}
          value={
            cost === null
              ? "–"
              : cost.toLocaleString(locale, {
                  style: "currency",
                  currency: "USD",
                  maximumFractionDigits: 4,
                })
          }
        />
        <Value
          label={gt`Tokens per USD`}
          value={cost && cost > 0 ? Math.round(total / cost).toLocaleString(locale) : "–"}
        />
      </dl>
      {missing && (
        <p className="break-words text-muted-foreground">{gt`Set a price for ${{ model: missing }} in Usage → Custom model prices.`}</p>
      )}
    </>
  );
}

function LiveTiming({ data, threadRef }: { data: Metrics; threadRef: ScopedThreadRef }) {
  const now = toServerClock(threadRef.environmentId, useNowSecond());
  return <Timing data={data} now={now} />;
}

function Timing({ data, now }: { data: Metrics; now: number }) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useFormattingLocale();
  let total = data.duration;
  let toolTime = data.toolMs;
  for (const clock of data.clocks) {
    const delta = Math.max(0, now - (clock.since ?? now));
    total += delta;
    if (clock.toolRunning) toolTime += delta;
  }
  const waits = total - toolTime;
  const speed =
    data.timed === data.turns && waits > 0 && data.tokens.hasOutputs && data.tokens.output !== null
      ? (data.tokens.output * 1000) / waits
      : null;
  const duration = (ms: number | null) =>
    ms === null ? "–" : ms === 0 ? gt`${{ ms: 0 }}ms` : formatDuration(ms, resolve);
  const portion = (ms: number) =>
    total > 0
      ? `${(ms / total).toLocaleString(locale, { style: "percent", maximumFractionDigits: 1 })} · ${duration(ms)}`
      : duration(data.timed ? ms : null);
  return (
    <section className="space-y-2 py-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-medium">{gt`Elapsed time`}</h3>
        <strong className="text-sm">{duration(data.timed ? total : null)}</strong>
      </div>
      {total > 0 && (
        <Meter
          share={toolTime / total}
          color="bg-violet-500"
          track="bg-zinc-400 dark:bg-zinc-500"
        />
      )}
      <dl className="space-y-1.5">
        <Value color="bg-violet-500" label={gt`Tool execution`} value={portion(toolTime)} />
        <Value
          color="bg-zinc-400 dark:bg-zinc-500"
          label={gt`Model and other waits`}
          value={portion(waits)}
        />
        <Value
          label={gt`Output tokens/s (excl. tools)`}
          value={speed === null ? "–" : speed.toLocaleString(locale, { maximumFractionDigits: 1 })}
        />
      </dl>
      {data.timed !== data.turns && (
        <p className="text-muted-foreground">{gt`Turns with complete timing: ${{ count: data.timed }} / ${{ total: data.turns }}`}</p>
      )}
      {data.slowest && (
        <div className="space-y-1 rounded-md bg-muted/50 p-2">
          <dl>
            <Value label={gt`Longest command`} value={duration(data.slowest.ms)} />
          </dl>
          <code className="block max-h-24 overflow-y-auto break-all">{data.slowest.command}</code>
        </div>
      )}
    </section>
  );
}
