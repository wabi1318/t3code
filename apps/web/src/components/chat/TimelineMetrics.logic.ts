import type { ThreadStructure, ThreadStructureTurnItem } from "@t3tools/client-runtime/state/shell";
import { verificationSummary } from "@t3tools/shared/toolOutput";
import {
  commandDisplayText,
  splitFirstShellCommand,
} from "@t3tools/client-runtime/work-log/command-label";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { type TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import { type UsageModelRate } from "@t3tools/contracts/usage";
import * as DateTime from "effect/DateTime";

const TOOL_TYPES = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
]);
const CHECK =
  /^(?:(?:vp|npm|pnpm|yarn|bun|deno|cargo|go|dotnet|make|uv|poetry|npx)(?:\s+(?:run|exec|--filter\s+\S+|-F\s+\S+))*\s+)?(?:node\s+--test|vitest|jest|pytest|scenarios|playwright\s+test|unittest|rspec|phpunit|tsc|eslint|ruff\s+check|lint|typecheck|verify|validate|check|test)(?:[:.-][\w.-]+)?(?:\s|$)/u;
const SCRIPT =
  /^(?:(?:python3?|node|bash|sh|bun)\s+)?(?:[\w./-]+\/)?(?:test|check|verify|validate|run-tests)(?:[-_.][\w.-]+)?\.(?:sh|py|[cm]?[jt]s)(?:\s|$)/u;

function verificationCommand(raw: string) {
  let rest: string | null = commandDisplayText(raw).trim();
  const checks: string[] = [];
  const cwd: string[] = [];
  let masked = false;
  for (let i = 0; rest && i < 64; i++) {
    const part = splitFirstShellCommand(rest);
    rest = part.remainingCommand;
    const command = part.firstCommand.trim();
    const directory = /^cd\s+(.+)$/u.exec(command)?.[1];
    if (directory) {
      if (directory.startsWith("/")) cwd.length = 0;
      for (const part of directory.split("/")) {
        if (part === ".") continue;
        if (part === ".." && cwd.length && cwd.at(-1) !== "..") cwd.pop();
        else cwd.push(part);
      }
      continue;
    }
    const program = command.replace(
      /^(?:\w+=\S+\s+)*(?:python3?\s+-m\s+|\.\/node_modules\/\.bin\/)?/u,
      "",
    );
    if (
      !/^(?:test|check)(?:\s|$)/u.test(program) &&
      (CHECK.test(program) || SCRIPT.test(program))
    ) {
      const prefix = cwd.length ? `cd ${cwd.join("/")} && ` : "";
      checks.push(prefix + command.replace(/\s+(?:\d*>>?|&>)\s*.*$/u, ""));
    }
    if (checks.length && rest && part.separator !== "&&") masked = true;
  }
  if (!checks.length || rest) return null;
  return { command: checks.join(" && "), masked, multiple: checks.length > 1 };
}

type Check = { command: string; passed: boolean | null };
type CommandItem = Extract<ThreadStructureTurnItem, { type: "command_execution" }>;

// Items keep their identity until they change, so a running turn parses only its new commands.
const commandChecks = new WeakMap<CommandItem, Check | null>();

function commandCheck(item: CommandItem) {
  let check = commandChecks.get(item);
  if (check === undefined) {
    check = readCommandCheck(item);
    commandChecks.set(item, check);
  }
  return check;
}

function readCommandCheck(item: CommandItem): Check | null {
  const check = verificationCommand(item.input);
  if (!check) return null;
  const summary = item.verificationResult ?? verificationSummary(item.output);
  let passed: boolean | null = null;
  if (item.status === "completed" || item.status === "failed") {
    if (check.masked) {
      if (summary === "failed") passed = false;
      else if (summary === "passed" && !check.multiple) passed = true;
    } else if (item.status === "failed" || item.outputIndicatesFailure) passed = false;
    else if (item.exitCode !== undefined) passed = item.exitCode === 0;
    else if (summary && summary !== "empty") passed = summary === "passed";
  }
  if (summary === "empty" && (check.masked || passed !== false)) return null;
  return { command: check.command, passed };
}

type Span = { start: number; end: number };
function elapsed(spans: Span[]) {
  let total = 0;
  let until = -Infinity;
  for (const { start, end } of spans.sort((a, b) => a.start - b.start)) {
    total += Math.max(0, end - Math.max(start, until));
    until = Math.max(until, end);
  }
  return total;
}

function measureRun(run: OrchestrationV2Run, items: ThreadStructureTurnItem[]) {
  const start = run.startedAt && DateTime.toEpochMillis(run.startedAt);
  const live = run.completedAt === null && ["starting", "running", "waiting"].includes(run.status);
  const end = run.completedAt && DateTime.toEpochMillis(run.completedAt);
  let asOf = end ?? start ?? 0;
  let openTool: number | null = null;
  const spans: Span[] = [];
  const checks = new Map<string, Check>();
  let tools = 0;
  let complete = start !== null && (live || (end !== null && end >= start));
  let anchor: string | undefined;
  let slowest: { command: string; ms: number } | undefined;
  for (const item of items) {
    if (item.deferredWork) anchor = item.id;
    if (!TOOL_TYPES.has(item.type) || item.toolNonExecutionKind) continue;
    tools++;
    if (item.type === "command_execution") {
      const check = commandCheck(item);
      if (check) checks.set(check.command, check);
    }
    if (!item.startedAt || start === null) {
      complete = false;
      continue;
    }
    const from = DateTime.toEpochMillis(item.startedAt);
    if (!item.completedAt) {
      if (live && isOrchestrationV2WorkActive(item.status)) {
        openTool = Math.min(openTool ?? from, from);
        asOf = Math.max(asOf, from);
      } else complete = false;
      continue;
    }
    const to = DateTime.toEpochMillis(item.completedAt);
    if (live) asOf = Math.max(asOf, to);
    if (to < from) complete = false;
    spans.push({ start: Math.max(start, from), end: Math.min(asOf, to) });
    if (item.type === "command_execution" && to - from > (slowest?.ms ?? 0)) {
      slowest = { command: commandDisplayText(item.input), ms: to - from };
    }
  }
  // Once a tool is open, every tick extends the union by exactly one tick.
  if (openTool !== null && start !== null)
    spans.push({ start: Math.max(openTool, start), end: asOf });
  const final = [...checks.values()];
  const scored =
    !anchor &&
    (run.status === "completed" || run.status === "failed") &&
    final.length > 0 &&
    (final.some((check) => check.passed === false) ||
      final.every((check) => check.passed !== null));
  return {
    run,
    live,
    tools,
    anchor,
    slowest,
    checks: final,
    passed: scored ? final.every((check) => check.passed) : null,
    timing:
      complete && !anchor && start !== null
        ? {
            total: asOf - start,
            tools: elapsed(spans),
            since: live ? asOf : null,
            toolRunning: openTool !== null,
          }
        : null,
  };
}

function tokenMetrics(usage: readonly (TurnTokenUsage | undefined)[]) {
  const measured = usage.filter(
    (u): u is TurnTokenUsage => u !== undefined && u.usageStatus !== "unavailable",
  );
  function sum(key: "inputTokens" | "cachedInputTokens" | "cacheCreationTokens" | "outputTokens") {
    if (!measured.length) return null;
    let total = 0;
    for (const entry of measured) {
      const count = entry[key];
      if (count === undefined) return null;
      total += count;
    }
    return total;
  }
  const trips = measured.flatMap((entry) => entry.modelRoundTrips ?? []);
  const input = sum("inputTokens");
  const read = sum("cachedInputTokens");
  return {
    partial: measured.length !== usage.length || measured.some((u) => u.usageStatus !== "complete"),
    input,
    read,
    write: sum("cacheCreationTokens"),
    output: sum("outputTokens"),
    hit: input && read !== null && read <= input ? read / input : null,
    trips: trips.length ? trips.reduce((a, b) => a + b, 0) : null,
    incompleteTrips: trips.length !== usage.length,
  };
}

export function timelineMetrics(projection: ThreadStructure, selection: string) {
  const items = new Map<string, ThreadStructureTurnItem[]>();
  const prompts = new Map<string, string>();
  for (const { item, visibility } of projection.visibleTurnItems) {
    if (visibility !== "local" || !item.runId) continue;
    const group = items.get(item.runId);
    if (group) group.push(item);
    else items.set(item.runId, [item]);
    if (item.type === "user_message" && !prompts.has(item.runId)) {
      prompts.set(item.runId, item.text.slice(0, 80).replace(/\s+/gu, " ").trim());
    }
  }
  const runs = projection.runs.filter((run) => run.status !== "rolled_back" && items.has(run.id));
  const selected = runs.find((run) => run.id === selection);
  const group = selected ? [selected] : runs;
  const rows = group.map((run) => measureRun(run, items.get(run.id) ?? []));
  const attempts = new Map(projection.attempts.map((attempt) => [attempt.id, attempt.runId]));
  for (const run of runs) if (run.activeAttemptId) attempts.set(run.activeAttemptId, run.id);
  const samples = new Map<string, number>();
  const byRun = new Map<
    string,
    { model: string | undefined; usage: TurnTokenUsage | undefined }[]
  >();
  for (const turn of projection.providerTurns) {
    const id = turn.runAttemptId && attempts.get(turn.runAttemptId);
    if (!id || turn.turnTokenUsage?.localCommand) continue;
    if (turn.tokenUsage?.inputTokens !== undefined) samples.set(id, turn.tokenUsage.inputTokens);
    const entry = { model: turn.model, usage: turn.turnTokenUsage };
    const values = byRun.get(id);
    if (values) values.push(entry);
    else byRun.set(id, [entry]);
  }
  const entries = group.flatMap((run) =>
    (byRun.get(run.id) ?? [{ model: undefined, usage: undefined }]).map(({ model, usage }) => ({
      model:
        (usage?.models?.length ?? 0) > 1
          ? undefined
          : (usage?.models?.[0] ?? model ?? run.modelSelection.model),
      usage,
    })),
  );
  const usage = entries.map((entry) => entry.usage);
  const tokens = {
    entries,
    models: [
      ...new Set(
        entries.flatMap(({ model, usage }) =>
          model &&
          model.length <= 512 &&
          usage?.inputTokens !== undefined &&
          usage.outputTokens !== undefined
            ? [model]
            : [],
        ),
      ),
    ].sort(),
    hasOutputs: usage.every(
      (u) => u?.outputTokens !== undefined && u.usageStatus !== "unavailable",
    ),
    ...tokenMetrics(usage),
    first: usage[0]?.firstInputTokens ?? samples.get(group[0]?.id ?? ""),
    last: usage.at(-1)?.lastInputTokens ?? samples.get(group.at(-1)?.id ?? ""),
  };
  const timed = rows.flatMap((row) => (row.timing ? [row.timing] : []));
  const scored = rows.filter((row) => row.passed !== null);
  return {
    runs,
    selected,
    prompts,
    tokens,
    turns: rows.length,
    live: rows.some((row) => row.live),
    clocks: timed.filter((t) => t.since !== null),
    tools: rows.reduce((n, row) => n + row.tools, 0),
    anchor: rows.findLast((row) => row.anchor)?.anchor,
    scored: scored.length,
    passed: scored.filter((row) => row.passed).length,
    checks: rows.flatMap((row) =>
      row.checks.map((check) => ({ ...check, ordinal: row.run.ordinal })),
    ),
    slowest: rows.reduce<(typeof rows)[number]["slowest"]>(
      (best, row) => ((row.slowest?.ms ?? 0) > (best?.ms ?? 0) ? row.slowest : best),
      undefined,
    ),
    timed: timed.length,
    duration: timed.reduce((n, t) => n + t.total, 0),
    toolMs: timed.reduce((n, t) => n + t.tools, 0),
  };
}

export function timelineCost(
  tokens: ReturnType<typeof timelineMetrics>["tokens"],
  rates: readonly UsageModelRate[],
) {
  const prices = new Map(rates.map((rate) => [rate.model, rate]));
  let cost = 0;
  for (const { model, usage } of tokens.entries) {
    const price = model && prices.get(model);
    if (
      !price ||
      usage?.usageStatus === "unavailable" ||
      usage?.inputTokens === undefined ||
      usage.outputTokens === undefined
    )
      return null;
    const read = usage.cachedInputTokens ?? 0;
    const write = usage.cacheCreationTokens ?? 0;
    const input = usage.inputTokens - read - write;
    if (input < 0) return null;
    cost +=
      input * price.inputCostPerToken +
      read * price.cacheReadCostPerToken +
      write * price.cacheCreationCostPerToken +
      usage.outputTokens * price.outputCostPerToken;
  }
  return cost;
}
