import * as Schema from "effect/Schema";
import { isAbsolutePath } from "@t3tools/shared/path";

import { isWebUrl } from "../../browser/webUrl";

const SIDEBAR_PROGRESS_FEED_STATES = ["working", "you", "stopped", "done"] as const;
export type SidebarProgressFeedState = (typeof SIDEBAR_PROGRESS_FEED_STATES)[number];

export interface SidebarProgressFeedItem {
  readonly id: string;
  readonly title: string;
  readonly step: number;
  readonly state: SidebarProgressFeedState;
  readonly url: string | null;
  readonly detail: string | null;
  readonly since: string | null;
}

export interface SidebarProgressFeedView {
  readonly steps: ReadonlyArray<string>;
  readonly items: ReadonlyArray<SidebarProgressFeedItem>;
}

const STATE_ORDER: Readonly<Record<SidebarProgressFeedState, number>> = {
  stopped: 0,
  you: 1,
  working: 2,
  done: 3,
};

export const MAX_SIDEBAR_PROGRESS_FEED_STEPS = 32;
export const MAX_SIDEBAR_PROGRESS_FEED_ITEMS = 200;

const ProgressFeedEnvelopeSchema = Schema.Struct({
  steps: Schema.Array(Schema.String).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_SIDEBAR_PROGRESS_FEED_STEPS),
  ),
  items: Schema.Array(Schema.Unknown),
});

const ProgressFeedItemSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  step: Schema.Int,
  state: Schema.Literals(SIDEBAR_PROGRESS_FEED_STATES),
  url: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
  since: Schema.optionalKey(Schema.String),
});

const decodeEnvelope = Schema.decodeUnknownOption(ProgressFeedEnvelopeSchema);
const decodeItem = Schema.decodeUnknownOption(ProgressFeedItemSchema);

export function resolveSidebarProgressFeedPath(value: string): string | null {
  const path = value.trim();
  return path.startsWith("~/") || isAbsolutePath(path) ? path : null;
}

/** Malformed items are dropped; only a malformed feed as a whole returns null. */
export function parseSidebarProgressFeed(input: unknown): SidebarProgressFeedView | null {
  const envelope = decodeEnvelope(input);
  if (envelope._tag === "None") return null;

  const { steps, items } = envelope.value;
  const seenIds = new Set<string>();
  const parsed = items.flatMap((rawItem, index) => {
    const decoded = decodeItem(rawItem);
    if (decoded._tag === "None") return [];
    const raw = decoded.value;
    if (seenIds.has(raw.id)) return [];
    seenIds.add(raw.id);
    const item: SidebarProgressFeedItem = {
      id: raw.id,
      title: raw.title,
      step: Math.min(Math.max(raw.step, 0), steps.length - 1),
      state: raw.state,
      url: raw.url !== undefined && isWebUrl(raw.url) ? raw.url : null,
      detail: raw.detail ?? null,
      since: raw.since ?? null,
    };
    return [{ index, item }];
  });

  parsed.sort(
    (left, right) =>
      STATE_ORDER[left.item.state] - STATE_ORDER[right.item.state] || left.index - right.index,
  );

  return {
    steps,
    items: parsed.slice(0, MAX_SIDEBAR_PROGRESS_FEED_ITEMS).map(({ item }) => item),
  };
}
