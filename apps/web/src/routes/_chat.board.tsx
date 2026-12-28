import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { createFileRoute } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { BoardPage, type BoardSearch } from "../components/board/BoardPage";
import { BOARD_QUERY_MAX_LENGTH } from "../components/board/board.logic";

const isEnvironmentId = Schema.is(EnvironmentId);
const isThreadId = Schema.is(ThreadId);
const nonEmptyString = (raw: unknown) => (typeof raw === "string" && raw ? raw : undefined);

export const Route = createFileRoute("/_chat/board")({
  validateSearch: (raw: Record<string, unknown>): BoardSearch => {
    const { chatEnvironmentId, chatThreadId } = raw;
    const chat =
      isEnvironmentId(chatEnvironmentId) && isThreadId(chatThreadId)
        ? { chatEnvironmentId, chatThreadId }
        : undefined;
    const q = nonEmptyString(raw.q);
    return {
      // Only typed text is cut short: ids and project keys have to match whole.
      project: nonEmptyString(raw.project),
      q: q?.slice(
        0,
        BOARD_QUERY_MAX_LENGTH - Number(splitsSurrogatePair(q, BOARD_QUERY_MAX_LENGTH)),
      ),
      // Always set, so a value refused here cannot fall through from the unvalidated search.
      chatEnvironmentId: chat?.chatEnvironmentId,
      chatThreadId: chat?.chatThreadId,
      newChat: chat === undefined && raw.newChat === true ? true : undefined,
    };
  },
  component: BoardPage,
});
