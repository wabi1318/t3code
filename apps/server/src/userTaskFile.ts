// The tasks file is a Markdown checklist in the format raytodo reads and writes
// (https://github.com/sorafujitani/raycast-extention), so a person can edit it or share it with
// that app. Lines that are not tasks, and raytodo's own trailing comments, are kept as they are.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto digest is effectful; a sync hash keeps parsing pure.
import * as NodeCrypto from "node:crypto";

import {
  type UserTask,
  type UserTaskChangeInput,
  UserTaskId,
  UserTaskNotFoundError,
  type UserTaskPriority,
  type UserTaskStatus,
  UserTaskThreadLinkError,
} from "@t3tools/contracts/userTask";
import {
  formatThreadLink,
  parseThreadLinkHref,
  replaceThreadLinks,
} from "@t3tools/shared/threadLinks";
import * as Result from "effect/Result";

const CHECKBOX = /^(\s*(?:[-+*]|\d+[.)])\s+\[)([ xX/-])(\]\s+)(.*)$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const TRAILING_TAGS =
  /(?:[\t ]+<!-- (?:triage:(?:low|mid|high)|term:(?:daily|week|month|future)) -->)+$/;
const PRIORITY_TAG = /[\t ]+<!-- triage:(low|mid|high) -->/g;

const MARKERS: Record<UserTaskStatus, string> = {
  todo: " ",
  in_progress: "/",
  on_hold: "-",
  done: "x",
};
const statusOf = (marker: string): UserTaskStatus =>
  marker === "/" ? "in_progress" : marker === "-" ? "on_hold" : marker === " " ? "todo" : "done";

/** A checklist line taken apart, with the lines under it that move and go with it. */
interface TaskBlock {
  readonly before: string;
  readonly marker: string;
  readonly after: string;
  readonly title: string;
  readonly tags: string;
  readonly noteLines: ReadonlyArray<string>;
  /** Indented text someone wrote under the task by hand. */
  readonly otherLines: ReadonlyArray<string>;
}
type Block = string | TaskBlock;

const isTask = (block: Block): block is TaskBlock => typeof block !== "string";
const indentOf = (line: string) => /^\s*/.exec(line)![0];
const notePrefix = (before: string) => `${indentOf(before)}  >`;

function parseBlocks(text: string): { blocks: Block[]; endsInFence: boolean } {
  const lines = text === "" ? [] : text.split(/\r?\n/);
  const blocks: Block[] = [];
  let fence: string | undefined;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const marker = FENCE.exec(line);
    if (marker) {
      const run = marker[1]!;
      if (fence === undefined) fence = run;
      else if (run.startsWith(fence) && line.slice(marker[0].length).trim() === "") {
        fence = undefined;
      }
    }
    const match = marker || fence !== undefined ? null : CHECKBOX.exec(line);
    if (match === null) {
      blocks.push(line);
      continue;
    }
    const [, before, checkbox, after, rest] = match as unknown as [string, ...string[]];
    const tags = TRAILING_TAGS.exec(rest!)?.[0] ?? "";
    const prefix = notePrefix(before!);
    const takeWhile = (belongs: (line: string) => boolean) => {
      const start = index + 1;
      while (index + 1 < lines.length && belongs(lines[index + 1]!)) index++;
      return lines.slice(start, index + 1);
    };
    const noteLines = takeWhile((next) => next === prefix || next.startsWith(`${prefix} `));
    const otherLines = takeWhile(
      (next) =>
        next.trim() !== "" &&
        indentOf(next).length > indentOf(before!).length &&
        !CHECKBOX.test(next) &&
        !FENCE.test(next),
    );
    blocks.push({
      before: before!,
      marker: checkbox!,
      after: after!,
      title: rest!.slice(0, rest!.length - tags.length),
      tags,
      noteLines,
      otherLines,
    });
  }
  return { blocks, endsInFence: fence !== undefined };
}

function serializeBlocks(blocks: ReadonlyArray<Block>, newline: string): string {
  return blocks
    .flatMap((block) =>
      isTask(block)
        ? [
            `${block.before}${block.marker}${block.after}${block.title}${block.tags}`,
            ...block.noteLines,
            ...block.otherLines,
          ]
        : [block],
    )
    .join(newline);
}

/** The thread a line links to, when that link is all it holds. */
function threadOnly(line: string): UserTask["thread"] {
  let thread: UserTask["thread"];
  const rest = replaceThreadLinks(line, ({ environmentId, threadId }, label) => {
    thread = { environmentId, threadId, ...(label === undefined ? {} : { label }) };
    return "";
  });
  return rest.trim() === "" ? thread : undefined;
}

/** Callers pass a tool result's Markdown link, or only its address. */
function threadFromLink(link: string): UserTask["thread"] {
  const bare = parseThreadLinkHref(link.trim());
  if (bare === null) return threadOnly(link);
  return { environmentId: bare.environmentId, threadId: bare.threadId };
}

/** The last note line names the source thread, so raytodo shows it as part of the note. */
function readNote(block: TaskBlock): Pick<UserTask, "note" | "thread"> {
  const prefix = notePrefix(block.before);
  const lines = block.noteLines.map((line) => line.slice(prefix.length + 1));
  const thread = threadOnly(lines.at(-1) ?? "");
  return { note: (thread ? lines.slice(0, -1) : lines).join("\n"), thread };
}

function writeNote(before: string, note: string, thread: UserTask["thread"]): string[] {
  const prefix = notePrefix(before);
  const text = note.replace(/\r\n?/g, "\n").trimEnd();
  return [
    ...(text === "" ? [] : text.split("\n")),
    ...(thread ? [formatThreadLink(thread, thread.label)] : []),
  ].map((line) => (line === "" ? prefix : `${prefix} ${line}`));
}

const priorityOf = (tags: string): UserTaskPriority => {
  const tag = /triage:(low|mid|high)/.exec(tags)?.[1];
  return tag === "low" || tag === "high" ? tag : "normal";
};
const withPriority = (tags: string, priority: UserTaskPriority) =>
  `${tags.replace(PRIORITY_TAG, "")}${priority === "normal" ? "" : ` <!-- triage:${priority} -->`}`;

/** Two tasks can share a title, so ids carry each one's place and how many share it. Ids of the
 * remaining same-title tasks only change when their count changes; swapping same-title tasks, or
 * removing one and adding another, can give the same id to a different task. */
function withIds(blocks: ReadonlyArray<Block>): ReadonlyArray<readonly [UserTaskId, TaskBlock]> {
  const totals = new Map<string, number>();
  for (const block of blocks) {
    if (isTask(block)) totals.set(block.title, (totals.get(block.title) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return blocks.filter(isTask).map((block) => {
    const digest = NodeCrypto.createHash("sha256").update(block.title).digest("hex").slice(0, 10);
    const position = (seen.get(block.title) ?? 0) + 1;
    seen.set(block.title, position);
    const total = totals.get(block.title)!;
    return [UserTaskId.make(total === 1 ? digest : `${digest}-${position}-${total}`), block];
  });
}

const toTasks = (blocks: ReadonlyArray<Block>): ReadonlyArray<UserTask> =>
  withIds(blocks).map(([id, block]) => ({
    id,
    title: block.title,
    status: statusOf(block.marker),
    priority: priorityOf(block.tags),
    ...readNote(block),
  }));

export const parseUserTasks = (text: string): ReadonlyArray<UserTask> =>
  toTasks(parseBlocks(text).blocks);

const singleLine = (title: string) => title.replace(/\s+/g, " ").trim();

/** Ids name tasks in `text`, before any of the changes. */
export function changeUserTasks(
  text: string,
  { edit = [], move, remove = [], add = [] }: UserTaskChangeInput,
): Result.Result<
  {
    readonly text: string;
    readonly tasks: ReadonlyArray<UserTask>;
    readonly changedIds: ReadonlyArray<UserTaskId>;
  },
  UserTaskNotFoundError | UserTaskThreadLinkError
> {
  return Result.gen(function* () {
    const { blocks, endsInFence } = parseBlocks(text);
    // A changed task keeps its id here, so a later change in the same call still finds it.
    const current = new Map<UserTaskId, TaskBlock>(withIds(blocks));
    const find = (taskId: UserTaskId) => {
      const block = current.get(taskId);
      return block === undefined
        ? Result.fail(new UserTaskNotFoundError({ taskId }))
        : Result.succeed(block);
    };

    for (const { id, title, note, status, priority } of edit) {
      const block = yield* find(id);
      const next: TaskBlock = {
        ...block,
        title: title === undefined ? block.title : singleLine(title),
        marker: status === undefined ? block.marker : MARKERS[status],
        tags: priority === undefined ? block.tags : withPriority(block.tags, priority),
        noteLines:
          note === undefined
            ? block.noteLines
            : writeNote(block.before, note, readNote(block).thread),
      };
      blocks[blocks.indexOf(block)] = next;
      current.set(id, next);
    }

    if (move !== undefined && move.id !== move.beforeId) {
      const block = yield* find(move.id);
      const before = move.beforeId === null ? undefined : yield* find(move.beforeId);
      blocks.splice(blocks.indexOf(block), 1);
      blocks.splice(before ? blocks.indexOf(before) : blocks.findLastIndex(isTask) + 1, 0, block);
    }

    for (const id of new Set(remove)) {
      blocks.splice(blocks.indexOf(yield* find(id)), 1);
      current.delete(id);
    }

    const added: TaskBlock[] = [];
    for (const { title, note = "", status = "todo", priority = "normal", threadLink } of add) {
      const thread = threadLink === undefined ? undefined : threadFromLink(threadLink);
      if (threadLink !== undefined && thread === undefined) {
        return yield* Result.fail(new UserTaskThreadLinkError({ title }));
      }
      added.push({
        before: "- [",
        marker: MARKERS[status],
        after: "] ",
        title: singleLine(title),
        tags: withPriority("", priority),
        noteLines: writeNote("- [", note, thread),
        otherLines: [],
      });
    }
    if (added.length > 0) {
      const lastTask = blocks.findLastIndex(isTask);
      // An unclosed code block would swallow a task written after it.
      if (lastTask === -1 && endsInFence) blocks.unshift(...added);
      else if (lastTask !== -1) blocks.splice(lastTask + 1, 0, ...added);
      else blocks.splice(blocks.at(-1) === "" ? -1 : blocks.length, 0, ...added);
      // Text files end with a newline, which splits into one empty last line.
      if (blocks.at(-1) !== "") blocks.push("");
    }

    const nextText = serializeBlocks(blocks, text.includes("\r\n") ? "\r\n" : "\n");
    // Read back, so the ids and fields are the ones the next read gives.
    const next = parseBlocks(nextText).blocks;
    const nextIds = withIds(next).map(([id]) => id);
    const written = blocks.filter(isTask);
    const changed = [...edit.map(({ id }) => current.get(id)), ...added];
    return {
      text: nextText,
      tasks: toTasks(next),
      changedIds: [...new Set(changed)].flatMap((block) => {
        const index = block === undefined ? -1 : written.indexOf(block);
        return index === -1 ? [] : [nextIds[index]!];
      }),
    };
  });
}
