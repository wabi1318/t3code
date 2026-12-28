import {
  commandDisplayText,
  splitFirstShellCommand,
  tokenizeShellCommand,
} from "@t3tools/client-runtime/work-log/command-label";
import { resolveWorkEntryToolPresentation } from "@t3tools/client-runtime/work-log/presentation";
import { collectToolFilePaths } from "@t3tools/shared/toolActivity";
import { formatSearchToolLabel } from "@t3tools/shared/toolActivityCopy";
import { mSource, msg } from "gt-react";
import { type MessageResolver } from "~/i18n/messages";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

export type WorkTimelineStatus = "pending" | "in_progress" | "completed" | "failed" | "stopped";
export interface WorkTimelineNode {
  readonly id: string;
  readonly title: string;
  readonly status: WorkTimelineStatus;
  readonly statusLabel: string;
  readonly note: string;
  readonly depth: number;
  /** A file name listed under the edit that changed it. */
  readonly compact?: boolean;
  /** When this work started, if the thread recorded it. */
  readonly startedAt?: string;
  /** When this work finished, if the thread recorded it. */
  readonly completedAt?: string;
  /** Place in a run that overlapped the rows around it. */
  readonly concurrent?: "first" | "mid" | "last";
  /** Shell command for this row. The panel shows a short line until the row is opened. */
  readonly command?: string;
  /** Recorded parent item, when the thread stored one. */
  readonly parentId?: string;
  /** Short excerpt of the user input this work followed. */
  readonly prompt?: string;
}

export interface WorkTimelineSnapshot {
  readonly nodes: readonly WorkTimelineNode[];
  readonly updatedAt: string | null;
}
const STATUS_LABELS: Record<WorkTimelineStatus, string> = {
  pending: msg("Pending"),
  in_progress: msg("In progress"),
  completed: msg("Completed"),
  failed: msg("Failed"),
  stopped: msg("Stopped"),
};

type TurnVisibility = OrchestrationV2ProjectedTurnItem["visibility"];

export interface ThreadTimelineTodoStep {
  readonly id: string;
  readonly text: string;
  readonly status: "pending" | "running" | "completed";
}

export interface ThreadTimelineChange {
  readonly operation: string;
  readonly path: string;
}

export interface ThreadTimelineItem {
  readonly type: string;
  readonly id?: string;
  readonly title?: string | null;
  readonly activityStatus?: string;
  readonly detail?: string;
  readonly toolInput?: unknown;
  readonly changes?: ReadonlyArray<ThreadTimelineChange>;
  readonly text?: string;
  readonly parentId?: string | null;
  readonly startedAt?: DateTime.Utc | null;
  readonly completedAt?: DateTime.Utc | null;
  readonly updatedAt?: DateTime.Utc | null;
  readonly steps?: ReadonlyArray<ThreadTimelineTodoStep>;
  readonly visibility?: TurnVisibility;
  /** User input excerpt that this work followed. */
  readonly input?: string;
}

const WORK_TYPES = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
]);
const WORK_LIMIT = 40;
const GENERIC_FILE_TITLE =
  /^(?:changed|updated|edited|modified)(?:\s+\d+)?\s+(?:a\s+)?files?$|^file changes?$/iu;
export function projectThreadTimeline(
  items: ReadonlyArray<ThreadTimelineItem>,
  resolve: MessageResolver = mSource,
): WorkTimelineSnapshot {
  // Inherited rows are context from the parent thread. They stay out of the task tree.
  const ownItems = items.filter((item) => item.visibility !== "inherited");
  return { nodes: latestTasks(resolve, ownItems), updatedAt: lastTimestamp(items) };
}

function latestTasks(resolve: MessageResolver, items: readonly ThreadTimelineItem[]) {
  const tagged = tagInputs(items);
  let todoIndex = -1;
  let steps: ReadonlyArray<ThreadTimelineTodoStep> = [];
  tagged.forEach((item, index) => {
    if (item.type !== "todo_list" || !item.steps) return;
    todoIndex = index;
    steps = item.steps;
  });
  const plan = steps.map((step) => {
    const heading = planHeading(resolve, step.text.trim());
    return node(
      resolve,
      step.id,
      heading ?? step.text,
      stepStatus(step.status),
      heading ? step.text : "",
    );
  });
  const work = presentWork(
    resolve,
    tagged
      .slice(todoIndex + 1)
      .filter((item) => WORK_TYPES.has(item.type))
      .slice(-WORK_LIMIT),
  );
  return finishTaskNodes([...work, ...plan]);
}

function planHeading(resolve: MessageResolver, text: string): string | undefined {
  if (japaneseTitle(text)) return undefined;
  if (/^(?:run|execute)\b.*\btests?\b/iu.test(text)) return resolve(msg("Ran tests"));
  if (/^(?:read|inspect|review|check)\s/iu.test(text)) return resolve(msg("Review details"));
  if (/^(?:investigate|explore|research|analyze)\s/iu.test(text))
    return resolve(msg("Investigate"));
  if (/^(?:add|create|write)\s/iu.test(text)) return resolve(msg("Add new content"));
  if (/^(?:implement|update|edit|modify|refactor|fix)\s/iu.test(text))
    return resolve(msg("Make changes"));
  if (/^(?:verify|validate|test)\s/iu.test(text)) return resolve(msg("Verify behavior"));
  return undefined;
}

const PROMPT_LIMIT = 80;

function tagInputs(items: readonly ThreadTimelineItem[]): readonly ThreadTimelineItem[] {
  let input = "";
  return items.map((item) => {
    if (item.type === "user_message") {
      const next = promptExcerpt(item.text ?? "");
      if (next) input = next;
      return item;
    }
    if (!input || !WORK_TYPES.has(item.type)) return item;
    return { ...item, input };
  });
}

function promptExcerpt(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= PROMPT_LIMIT) return flat;
  return `${flat.slice(0, PROMPT_LIMIT - 1)}…`;
}

interface WorkPiece {
  readonly kind: "work";
  readonly item: ThreadTimelineItem;
  readonly index: number;
}

interface FilePiece {
  readonly kind: "files";
  readonly items: readonly ThreadTimelineItem[];
  readonly parentId: string | null;
  readonly input: string | null;
  readonly index: number;
}

function presentWork(
  resolve: MessageResolver,
  items: readonly ThreadTimelineItem[],
): readonly WorkTimelineNode[] {
  const pieces = groupPieces(items);
  const byId = new Map(
    pieces.flatMap((piece) =>
      piece.kind === "work" && piece.item.id ? [[piece.item.id, piece] as const] : [],
    ),
  );
  const childrenByParent = new Map<string, Array<WorkPiece | FilePiece>>();
  for (const piece of pieces) {
    const parentId = pieceParentId(piece);
    if (!parentId || !byId.has(parentId)) continue;
    const children = childrenByParent.get(parentId) ?? [];
    children.push(piece);
    childrenByParent.set(parentId, children);
  }
  const nodes: WorkTimelineNode[] = [];
  const emitted = new Set<string>();
  const emit = (piece: WorkPiece | FilePiece, depth: number) => {
    const key = pieceKey(piece);
    if (emitted.has(key)) return;
    emitted.add(key);
    if (piece.kind === "files") {
      nodes.push(
        ...fileTree(resolve, piece.items, depth, piece.index, piece.parentId, piece.input),
      );
      return;
    }
    const row = workNode(resolve, piece.item, piece.index);
    nodes.push(depth === 0 ? row : { ...row, depth });
    const children = piece.item.id ? (childrenByParent.get(piece.item.id) ?? []) : [];
    for (const child of [...children].reverse()) emit(child, depth + 1);
  };
  for (const piece of [...pieces].reverse()) {
    const parentId = pieceParentId(piece);
    if (parentId && byId.has(parentId)) continue;
    emit(piece, 0);
  }
  return nodes;
}

function groupPieces(items: readonly ThreadTimelineItem[]): Array<WorkPiece | FilePiece> {
  const pieces: Array<WorkPiece | FilePiece> = [];
  let fileRun: ThreadTimelineItem[] = [];
  let fileParent: string | null = null;
  let fileInput: string | null = null;
  const flush = () => {
    if (fileRun.length === 0) return;
    pieces.push({
      kind: "files",
      items: fileRun,
      parentId: fileParent,
      input: fileInput,
      index: pieces.length,
    });
    fileRun = [];
    fileParent = null;
    fileInput = null;
  };
  for (const item of items) {
    if (isGenericFile(item)) {
      const parentId = item.parentId ?? null;
      const input = item.input ?? null;
      if (fileRun.length > 0 && (parentId !== fileParent || input !== fileInput)) flush();
      fileParent = parentId;
      fileInput = input;
      fileRun.push(item);
      continue;
    }
    flush();
    pieces.push({ kind: "work", item, index: pieces.length });
  }
  flush();
  return pieces;
}

function pieceParentId(piece: WorkPiece | FilePiece): string | null {
  if (piece.kind === "files") return piece.parentId;
  return piece.item.parentId ?? null;
}

function pieceKey(piece: WorkPiece | FilePiece): string {
  if (piece.kind === "files") return `files-${piece.index}`;
  return piece.item.id ?? `idx-${piece.index}`;
}

function fileTree(
  resolve: MessageResolver,
  run: readonly ThreadTimelineItem[],
  depth: number,
  index: number,
  parentId: string | null,
  input: string | null,
): readonly WorkTimelineNode[] {
  const files = uniqueFiles(resolve, [...run].reverse().flatMap(fileChangesOf));
  const status = mergedWorkStatus(run);
  const id = run.flatMap((item) => (item.id ? [item.id] : [])).join("+") || `files-${index}`;
  const owned = (row: WorkTimelineNode) => annotate(row, parentId, input);
  if (files.length === 0) {
    return [owned(place(node(resolve, id, resolve(msg("Updated a file")), status), depth))];
  }
  const first = files[0];
  if (!first) return [];
  if (files.length === 1) {
    return [
      owned(
        place(
          timed(
            node(
              resolve,
              id,
              resolve(msg`${{ verb: first.verb }} ${{ name: first.name }}`),
              status,
            ),
            run,
          ),
          depth,
        ),
      ),
    ];
  }
  const sameVerb = files.every((file) => file.verb === first.verb);
  const parent = owned(
    place(
      timed(
        node(
          resolve,
          id,
          sameVerb
            ? resolve(msg`${{ verb: first.verb }} ${{ count: files.length }} files`)
            : resolve(msg`${{ count: files.length }} files`),
          status,
        ),
        run,
      ),
      depth,
    ),
  );
  const children = files.map((file, fileIndex) => ({
    ...place(
      node(
        resolve,
        `${id}:${fileIndex}`,
        sameVerb ? file.name : resolve(msg`${{ verb: file.verb }} ${{ name: file.name }}`),
        status,
      ),
      depth + 1,
    ),
    compact: true,
  }));
  return [parent, ...children];
}

function uniqueFiles(
  resolve: MessageResolver,
  changes: readonly ThreadTimelineChange[],
): readonly { readonly verb: string; readonly name: string }[] {
  const seen = new Set<string>();
  const files: { verb: string; name: string }[] = [];
  for (const change of changes) {
    const name = fileBasename(change.path);
    if (name.length === 0 || seen.has(name)) continue;
    seen.add(name);
    files.push({ verb: fileVerb(resolve, [change]), name });
  }
  return files;
}

function fileChangesOf(item: ThreadTimelineItem): readonly ThreadTimelineChange[] {
  if (item.changes && item.changes.length > 0) return item.changes;
  if (item.detail) return [{ operation: "edit", path: item.detail }];
  return [];
}

function isGenericFile(item: ThreadTimelineItem): boolean {
  if (item.type !== "file_change") return false;
  const raw = (item.title ?? "").trim();
  return (
    raw.length === 0 ||
    GENERIC_FILE_TITLE.test(raw) ||
    (!japaneseTitle(raw) && fileChangesOf(item).length > 0)
  );
}

function mergedWorkStatus(items: readonly ThreadTimelineItem[]): WorkTimelineStatus {
  const statuses = new Set(items.map((item) => workStatus(item.activityStatus ?? "")));
  if (statuses.has("in_progress")) return "in_progress";
  if (statuses.has("failed")) return "failed";
  return statuses.has("stopped") ? "stopped" : "completed";
}

function place(row: WorkTimelineNode, depth: number): WorkTimelineNode {
  return depth === 0 ? row : { ...row, depth };
}

function annotate(
  row: WorkTimelineNode,
  parentId: string | null,
  input: string | null,
): WorkTimelineNode {
  return {
    ...row,
    ...(parentId ? { parentId } : {}),
    ...(input ? { prompt: input } : {}),
  };
}

function timed(row: WorkTimelineNode, items: readonly ThreadTimelineItem[]): WorkTimelineNode {
  const span = runSpan(items);
  return {
    ...row,
    ...(span.startedAt === undefined ? {} : { startedAt: span.startedAt }),
    ...(span.completedAt === undefined ? {} : { completedAt: span.completedAt }),
  };
}

function runSpan(items: readonly ThreadTimelineItem[]): {
  readonly startedAt?: string;
  readonly completedAt?: string;
} {
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  let open = false;
  for (const item of items) {
    const startMs = epoch(item.startedAt ?? item.updatedAt);
    if (startMs === null) continue;
    start = Math.min(start, startMs);
    const endMs = epoch(item.completedAt);
    if (endMs === null) {
      if (workStatus(item.activityStatus ?? "") === "in_progress") open = true;
      continue;
    }
    end = Math.max(end, endMs);
  }
  if (!Number.isFinite(start)) return {};
  const startedAt = new Date(start).toISOString();
  if (open || !Number.isFinite(end) || end <= start) return { startedAt };
  return { startedAt, completedAt: new Date(end).toISOString() };
}

function markConcurrent(nodes: readonly WorkTimelineNode[]): readonly WorkTimelineNode[] {
  const role = new Array<"first" | "mid" | "last" | undefined>(nodes.length);
  let cluster: number[] = [];
  let overlap: { readonly start: number; readonly end: number } | null = null;
  const flush = () => {
    const first = cluster[0];
    const last = cluster.at(-1);
    if (cluster.length >= 2 && first !== undefined && last !== undefined) {
      role[first] = "first";
      role[last] = "last";
      for (let index = first + 1; index < last; index += 1) role[index] = "mid";
    }
    cluster = [];
    overlap = null;
  };
  nodes.forEach((node, index) => {
    if (node.compact) return;
    const span = nodeSpan(node);
    if (!span) {
      flush();
      return;
    }
    if (overlap && span.start < overlap.end && overlap.start < span.end) {
      overlap = {
        start: Math.max(overlap.start, span.start),
        end: Math.min(overlap.end, span.end),
      };
      cluster.push(index);
      return;
    }
    flush();
    cluster = [index];
    overlap = span;
  });
  flush();
  return nodes.map((node, index) => {
    const concurrent = role[index];
    return concurrent === undefined ? node : { ...node, concurrent };
  });
}

function nodeSpan(node: WorkTimelineNode): { readonly start: number; readonly end: number } | null {
  if (!node.startedAt) return null;
  const start = Date.parse(node.startedAt);
  if (Number.isNaN(start)) return null;
  if (!node.completedAt) {
    return node.status === "in_progress" ? { start, end: Number.POSITIVE_INFINITY } : null;
  }
  const end = Date.parse(node.completedAt);
  if (Number.isNaN(end) || end <= start) return null;
  return { start, end };
}

function finishTaskNodes(nodes: readonly WorkTimelineNode[]): readonly WorkTimelineNode[] {
  return segmentByPrompt(nodes).flatMap((segment) => markConcurrent(segment));
}

function segmentByPrompt(nodes: readonly WorkTimelineNode[]): WorkTimelineNode[][] {
  const segments: WorkTimelineNode[][] = [];
  let current: WorkTimelineNode[] = [];
  let prompt: string | undefined;
  let open = false;
  const flush = () => {
    if (current.length === 0) return;
    segments.push(current);
    current = [];
  };
  for (const node of nodes) {
    if (node.depth === 0 && !node.compact) {
      const next = node.prompt;
      if (open && next !== prompt) flush();
      prompt = next;
      open = true;
    }
    current.push(node);
  }
  flush();
  return segments;
}

function workNode(
  resolve: MessageResolver,
  item: ThreadTimelineItem,
  index: number,
): WorkTimelineNode {
  const phrase =
    item.type === "file_change" ? fileChangePhrase(resolve, item) : workPhrase(resolve, item);
  const row = annotate(
    timed(
      node(
        resolve,
        item.id || `work-${index}`,
        phrase.title,
        workStatus(item.activityStatus ?? ""),
        phrase.note,
      ),
      [item],
    ),
    item.parentId ?? null,
    item.input ?? null,
  );
  return item.type === "command_execution" && phrase.note ? { ...row, command: phrase.note } : row;
}

function workPhrase(
  resolve: MessageResolver,
  item: ThreadTimelineItem,
): { readonly title: string; readonly note: string } {
  switch (item.type) {
    case "command_execution":
      return commandPhrase(resolve, item);
    case "file_search":
      return searchPhrase(resolve, "files", item);
    case "web_search":
      return searchPhrase(resolve, "the web", item);
    default:
      return toolPhrase(resolve, item);
  }
}

function commandPhrase(
  resolve: MessageResolver,
  item: ThreadTimelineItem,
): {
  readonly title: string;
  readonly note: string;
} {
  const rawTitle = (item.title ?? "").trim();
  const script = commandDisplayText(item.detail ?? "");
  const command = commandText(script);
  const title =
    (rawTitle !== script && rawTitle !== item.detail && japaneseTitle(rawTitle)) ||
    (command ? commandWords(resolve, script) : excerpt(shortenPaths(rawTitle))) ||
    resolve(msg("Ran a command"));
  const note = command && command !== title ? command : "";
  return { title, note };
}

function searchPhrase(
  resolve: MessageResolver,
  kind: "files" | "the web",
  item: ThreadTimelineItem,
): { readonly title: string; readonly note: string } {
  const title = japaneseTitle(item.title ?? "");
  if (title) return { title, note: "" };
  return { title: searchTitle(resolve, kind, item.detail ?? ""), note: "" };
}

function searchTitle(resolve: MessageResolver, kind: "files" | "the web", value: string) {
  const query = shortenPaths(value.trim());
  if (!query)
    return kind === "files" ? resolve(msg("Search files")) : resolve(msg("Search the web"));
  const short = query.length > 40 ? `${query.slice(0, 39)}…` : query;
  return kind === "files"
    ? resolve(msg`Searched files for ${{ query: short }}`)
    : resolve(msg`Searched the web for ${{ query: short }}`);
}

function toolPhrase(
  resolve: MessageResolver,
  item: ThreadTimelineItem,
): { readonly title: string; readonly note: string } {
  const tool = (item.detail ?? "").trim();
  const title = japaneseTitle(item.title ?? "");
  if (title) return { title, note: "" };
  const input = item.toolInput;
  const status = item.activityStatus;
  const presentation = resolveWorkEntryToolPresentation(
    {
      label: tool,
      toolData: { input },
      toolLifecycleStatus:
        status === "completed" || status === "failed"
          ? status
          : status === "cancelled" || status === "interrupted"
            ? "stopped"
            : "inProgress",
    },
    undefined,
    resolve,
  );
  if (presentation) return { title: presentation.displayName, note: "" };
  if (/^(?:read|read_file|view_image)$/iu.test(tool)) {
    const path = collectToolFilePaths({ input })[0] ?? item.title?.match(/^Read\s+(.+)$/iu)?.[1];
    if (tool === "view_image")
      return { title: resolve(msg("View image")), note: path ? fileBasename(path) : "" };
    return {
      title: path
        ? resolve(msg`Read ${{ name: fileBasename(path) }}`)
        : resolve(msg("Read a file")),
      note: "",
    };
  }
  if (/^(?:grep|glob|search)$/iu.test(tool)) {
    return {
      title: formatSearchToolLabel({ input }, resolve) ?? resolve(msg("Search files")),
      note: "",
    };
  }
  if (tool) return { title: resolve(msg`Used ${{ tool }}`), note: "" };
  return { title: resolve(msg("Used a tool")), note: "" };
}

function japaneseTitle(title: string): string {
  return /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(title)
    ? excerpt(shortenPaths(title))
    : "";
}

function commandText(raw: string): string {
  const line = (raw.split("\n", 1)[0] ?? "").trim();
  if (!line) return "";
  return excerpt(
    shortenPaths(line)
      .replace(/\.\/node_modules\/\.bin\//gu, "")
      .replace(/\s+/gu, " ")
      .trim(),
  );
}

function commandWords(resolve: MessageResolver, script: string): string {
  let rest: string | null = script;
  let words: string[] = [];
  for (let i = 0; rest && i < 16; i++) {
    const part = splitFirstShellCommand(rest);
    rest = part.remainingCommand;
    words = tokenizeShellCommand(part.firstCommand) ?? [];
    while (words[0] && /^\w+=/u.test(words[0])) words.shift();
    if (words.length && !/^(?:cd|echo|set|export|pwd)$/u.test(words[0] ?? "")) break;
  }
  const program = fileBasename(words[0] ?? "");
  if (!program) return resolve(msg("Ran a command"));
  const args = words.slice(1);
  if (program === "git") {
    const action = args[0] === "-C" ? args[2] : args[0];
    if (action === "status") return resolve(msg("Check working tree status"));
    if (action === "diff") return resolve(msg("Review changes"));
    if (action === "log") return resolve(msg("Check commit history"));
    return action ? resolve(msg`Ran ${{ command: `git ${action}` }}`) : resolve(msg("Ran git"));
  }
  if (program === "rg" || program === "grep") {
    if (args.includes("--files")) return resolve(msg("List files"));
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? "";
      if (
        /^(?:-[gGtTCABm]|--(?:glob|type|type-not|context|after-context|before-context|max-count))$/u.test(
          arg,
        )
      ) {
        i++;
      } else if (!arg.startsWith("-")) {
        return searchTitle(resolve, "files", arg);
      }
    }
    return resolve(msg("Search files"));
  }
  if (program === "ls" || program === "find" || program === "tree")
    return resolve(msg("List files"));
  if (/^(?:cat|head|tail|less|sed)$/u.test(program)) {
    const name = args.at(-1);
    if (program === "sed" && !args.includes("-n")) return resolve(msg`Ran ${{ command: program }}`);
    return name && !name.startsWith("-") && !/^\d+$/u.test(name)
      ? resolve(msg`Read ${{ name: fileBasename(name) }}`)
      : resolve(msg("Read a file"));
  }
  const task = /^(?:vp|npm|pnpm|yarn|bun|npx|cargo|go|make)$/u.test(program)
    ? args[0] === "run" || args[0] === "exec"
      ? args[1]
      : args[0]
    : program;
  if (task === "app-sync") return resolve(msg("Installed the app"));
  if (task === "fmt" || task === "format") return resolve(msg("Formatted files"));
  if (task === "lint" || task === "eslint") return resolve(msg("Linted files"));
  if (task === "typecheck" || task === "effect-tsgo" || task === "tsc" || task === "tsrs")
    return resolve(msg("Typechecked"));
  if (task === "check" || task === "check:changed") return resolve(msg("Check code"));
  if (task === "build") return resolve(msg("Build project"));
  if (program !== "test" && /^(?:test|vitest|jest|pytest)(?:$|:)/u.test(task ?? ""))
    return resolve(msg("Ran tests"));
  return resolve(msg`Ran ${{ command: program }}`);
}

function shortenPaths(text: string): string {
  return text.replace(/(?:^|[\s"'`(])((?:\.\.?\/|\/)[^\s"'`)]+)/gu, (match, path: string) => {
    return `${match.slice(0, match.length - path.length)}${fileBasename(path)}`;
  });
}

function fileChangePhrase(
  resolve: MessageResolver,
  item: ThreadTimelineItem,
): {
  readonly title: string;
  readonly note: string;
} {
  const changes = item.changes ?? [];
  const paths = changes.map((change) => change.path).filter((path) => path.length > 0);
  if (paths.length === 0 && item.detail) paths.push(item.detail);
  const names = [...new Set(paths.map(fileBasename))];
  const raw = (item.title ?? "").trim();
  const title = excerpt(raw);
  const note = names
    .filter((name) => !title.includes(name))
    .slice(0, 4)
    .join(", ");
  return { title, note };
}

function fileVerb(resolve: MessageResolver, changes: ReadonlyArray<ThreadTimelineChange>): string {
  const operations = changes.map((change) => change.operation.toLowerCase());
  if (operations.length === 0) return resolve(msg("Updated"));
  if (operations.every((operation) => /delete|remove/u.test(operation)))
    return resolve(msg("Deleted"));
  if (operations.every((operation) => /rename|move/u.test(operation)))
    return resolve(msg("Renamed"));
  if (operations.every((operation) => /add|create|write/u.test(operation)))
    return resolve(msg("Created"));
  return resolve(msg("Edited"));
}

function fileBasename(path: string): string {
  const parts = path.split(/[\\/]/u).filter((part) => part.length > 0);
  return parts.at(-1) || path;
}

function workStatus(activity: string): WorkTimelineStatus {
  if (activity === "completed" || activity === "failed") return activity;
  if (activity === "cancelled" || activity === "interrupted") return "stopped";
  return "in_progress";
}

function node(
  resolve: MessageResolver,
  id: string,
  title: string,
  status: WorkTimelineStatus,
  note = "",
): WorkTimelineNode {
  return {
    id,
    title,
    status,
    statusLabel: resolve(STATUS_LABELS[status]),
    note,
    depth: 0,
  };
}

export function toThreadTimelineItem(
  item: OrchestrationV2TurnItem,
  visibility: TurnVisibility,
): ThreadTimelineItem {
  const view: ThreadTimelineItem = {
    type: item.type,
    id: item.id,
    title: item.title,
    activityStatus: item.status,
    detail: workDetail(item),
    parentId: item.parentItemId,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    updatedAt: item.updatedAt,
    ...(visibility === "local" ? {} : { visibility }),
  };
  if (item.type === "dynamic_tool") return { ...view, toolInput: item.input };
  if (item.type === "user_message") return { ...view, text: item.text };
  if (item.type === "todo_list") return { ...view, steps: item.steps };
  if (item.type === "file_change") {
    return {
      ...view,
      ...(item.changes === undefined
        ? {}
        : {
            changes: item.changes.map((change) => ({
              operation: change.operation,
              path: change.path,
            })),
          }),
    };
  }
  return view;
}

function workDetail(item: OrchestrationV2TurnItem): string {
  switch (item.type) {
    case "command_execution":
      return item.input;
    case "file_change":
      return item.fileName;
    case "file_search":
      return item.pattern ?? "";
    case "web_search":
      return item.patterns?.join(", ") ?? "";
    case "dynamic_tool":
      return item.toolName ?? "";
    default:
      return "";
  }
}

function stepStatus(status: ThreadTimelineTodoStep["status"]): WorkTimelineStatus {
  if (status === "completed") return "completed";
  if (status === "running") return "in_progress";
  return "pending";
}

function lastTimestamp(items: ReadonlyArray<ThreadTimelineItem>): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const stamp = timestamp(items[index]?.updatedAt ?? items[index]?.startedAt);
    if (stamp) return stamp;
  }
  return null;
}

function epoch(value: DateTime.Utc | null | undefined): number | null {
  if (!value) return null;
  return DateTime.toEpochMillis(value);
}

function timestamp(value: DateTime.Utc | null | undefined): string | null {
  if (!value) return null;
  return DateTime.formatIso(value);
}

function excerpt(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= 240) return flat;
  return `${flat.slice(0, 239)}…`;
}
