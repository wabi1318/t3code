import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { BoardPage, type BoardSearch } from "../components/board/BoardPage";

const MAX_SEARCH_VALUE_LENGTH = 200;

const searchString = (raw: unknown) =>
  typeof raw === "string" && raw ? raw.slice(0, MAX_SEARCH_VALUE_LENGTH) : undefined;

export const Route = createFileRoute("/_chat/board")({
  validateSearch: (raw: Record<string, unknown>): BoardSearch => {
    const chatEnvironmentId = searchString(raw.chatEnvironmentId);
    const chatThreadId = searchString(raw.chatThreadId);
    return {
      // Project keys hold paths, which can run past the limit for typed text.
      project: typeof raw.project === "string" && raw.project ? raw.project : undefined,
      q: searchString(raw.q),
      ...(chatEnvironmentId !== undefined && chatThreadId !== undefined
        ? {
            chatEnvironmentId: chatEnvironmentId as EnvironmentId,
            chatThreadId: chatThreadId as ThreadId,
          }
        : { newChat: raw.newChat === true ? true : undefined }),
    };
  },
  component: BoardPage,
});
