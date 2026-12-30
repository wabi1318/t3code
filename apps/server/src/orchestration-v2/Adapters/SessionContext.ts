import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { type ThreadContextBlock } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { field } from "../unknownField.ts";

type Block = ThreadContextBlock;
type Entry = Record<string, unknown>;

function append(blocks: Block[], kind: Block["kind"], value: unknown, name?: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text) blocks.push({ kind, text, ...(typeof name === "string" ? { name } : {}) });
}

function content(blocks: Block[], kind: Block["kind"], value: unknown) {
  if (typeof value === "string") append(blocks, kind, value);
  if (!Array.isArray(value)) return;
  for (const part of value) {
    switch (field(part, "type")) {
      case "tool_use":
        append(blocks, "call", field(part, "input"), field(part, "name"));
        break;
      case "tool_result":
        content(blocks, "result", field(part, "content"));
        break;
      case "text":
      case "input_text":
      case "output_text":
        append(blocks, kind, field(part, "text"));
        break;
    }
  }
}

function codexItem(blocks: Block[], item: Entry) {
  switch (item.type) {
    case "message":
      content(
        blocks,
        item.role === "user" || item.role === "assistant" ? item.role : "instructions",
        item.content,
      );
      break;
    case "additional_tools":
      append(blocks, "tools", item.tools);
      break;
    case "custom_tool_call":
    case "function_call":
      append(blocks, "call", item.arguments ?? item.input, item.name);
      break;
    case "function_call_output":
    case "custom_tool_call_output":
      content(blocks, "result", item.output);
      break;
    case "web_search_call":
      append(blocks, "call", item.action, "web_search");
      break;
    case "compaction":
      append(blocks, "summary", item.summary ?? item.message);
      break;
  }
}

export function codexContext(threadId: string) {
  const instructions: Block[] = [];
  const blocks: Block[] = [];
  const starts: number[] = [];
  let valid = false;
  return {
    push(entry: Entry) {
      const payload = entry.payload;
      if (!Predicate.isObject(payload)) return;
      if (entry.type === "session_meta") {
        valid = payload.id === threadId;
        instructions.length = 0;
        append(instructions, "instructions", field(payload.base_instructions, "text"));
      } else if (entry.type === "response_item") {
        codexItem(blocks, payload);
      } else if (entry.type === "compacted") {
        // replacement_history includes the retained tail. Replaying both duplicates tool results.
        blocks.length = starts.length = 0;
        if (Array.isArray(payload.replacement_history) && payload.replacement_history.length > 0) {
          for (const item of payload.replacement_history) {
            if (Predicate.isObject(item)) codexItem(blocks, item);
          }
        } else append(blocks, "summary", payload.message);
      } else if (entry.type === "event_msg") {
        if (payload.type === "task_started" || payload.type === "turn_started")
          starts.push(blocks.length);
        if (payload.type === "thread_rolled_back") {
          const count = payload.num_turns;
          if (
            typeof count !== "number" ||
            !Number.isSafeInteger(count) ||
            count < 1 ||
            count > starts.length
          ) {
            valid = false;
            return;
          }
          blocks.length = starts[starts.length - count]!;
          starts.length -= count;
        }
      }
    },
    result: () => (valid && blocks.length ? [...instructions, ...blocks] : null),
  };
}

export function claudeContext(head?: string) {
  const rows = new Map<
    string,
    { parent: unknown; blocks: Block[]; messageId?: unknown; calls: unknown[]; results: unknown[] }
  >();
  let last: string | undefined;
  return {
    push(entry: Entry) {
      if (entry.isSidechain || typeof entry.uuid !== "string") return;
      if (entry.subtype === "compact_boundary") {
        rows.clear();
        last = undefined;
      }
      const blocks: Block[] = [];
      if (entry.type === "user" || entry.type === "assistant") {
        content(
          blocks,
          entry.isCompactSummary ? "summary" : entry.type,
          field(entry.message, "content"),
        );
        last = entry.uuid;
      }
      const parts = field(entry.message, "content");
      const ids = (type: string, key: string) =>
        Array.isArray(parts)
          ? parts.filter((part) => field(part, "type") === type).map((part) => field(part, key))
          : [];
      rows.set(entry.uuid, {
        parent: entry.parentUuid,
        blocks,
        messageId: entry.type === "assistant" ? field(entry.message, "id") : undefined,
        calls: ids("tool_use", "id"),
        results: ids("tool_result", "tool_use_id"),
      });
    },
    result() {
      const chain = new Set<string>();
      const messages = new Set<unknown>();
      let cursor: unknown = head ?? last;
      while (typeof cursor === "string" && !chain.has(cursor)) {
        const row = rows.get(cursor);
        if (!row) break;
        chain.add(cursor);
        if (row.messageId !== undefined) messages.add(row.messageId);
        cursor = row.parent;
      }
      // Parallel tool calls branch off the parent chain: they share its message id, and their
      // results answer those calls.
      const calls = new Set<unknown>();
      const blocks: Block[] = [];
      for (const [uuid, row] of rows) {
        if (
          !chain.has(uuid) &&
          !messages.has(row.messageId) &&
          !row.results.some((id) => calls.has(id))
        )
          continue;
        for (const id of row.calls) calls.add(id);
        blocks.push(...row.blocks);
      }
      return blocks;
    },
  };
}

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export const readSessionContext = Effect.fn("readSessionContext")(function* (
  fs: FileSystem.FileSystem,
  path: string,
  reader: { push(entry: Entry): void; result(): Block[] | null },
) {
  const info = yield* fs.stat(path);
  if (info.type !== "File" || info.size > BigInt(PROVIDER_SEND_TURN_MAX_FILE_BYTES)) return null;
  return yield* fs.stream(path).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) =>
      Effect.sync(() => {
        if (!line) return;
        const row = decodeLine(line);
        if (row._tag === "Some" && Predicate.isObject(row.value)) reader.push(row.value);
      }),
    ),
    Effect.map(() => reader.result()),
  );
});
