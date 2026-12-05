import { create } from "zustand";

interface BoardDraft {
  readonly text: string;
  readonly submitting: boolean;
  /** The project the text was typed for, so a target that changes does not inherit it. */
  readonly projectKey: string | null;
  /** Counts edits, so a send can tell the text it sent from the same text typed again. */
  readonly revision: number;
}

const EMPTY_BOARD_DRAFT: BoardDraft = {
  text: "",
  submitting: false,
  projectKey: null,
  revision: 0,
};

/**
 * Text typed on the board until it is sent, by the project the board points at. It outlives the
 * box, so looking at a card or leaving the board does not lose it, and stays out of the board's
 * own state, so typing does not re-render every card.
 */
export function createBoardDrafts() {
  // A map, because keys come from the URL and a record would answer for "constructor".
  const useDrafts = create<ReadonlyMap<string, BoardDraft>>(() => new Map());
  const read = (key: string) => useDrafts.getState().get(key) ?? EMPTY_BOARD_DRAFT;
  const write = (key: string, draft: BoardDraft) =>
    useDrafts.setState((drafts) => new Map(drafts).set(key, draft), true);

  return {
    read,
    useDraft: (key: string | null) =>
      useDrafts((drafts) => (key === null ? undefined : drafts.get(key)) ?? EMPTY_BOARD_DRAFT),
    useProjectKey: (key: string | null) =>
      useDrafts((drafts) => (key === null ? null : (drafts.get(key)?.projectKey ?? null))),
    type: (key: string, projectKey: string | null, text: string) => {
      const draft = read(key);
      write(key, {
        ...draft,
        text,
        projectKey: text === "" ? null : (draft.projectKey ?? projectKey),
        revision: draft.revision + 1,
      });
    },
    /** Sends the text once; a second call while one is under way does nothing. */
    submit: async (key: string, send: (text: string) => Promise<boolean>): Promise<void> => {
      const { text, submitting, revision } = read(key);
      if (submitting || text.trim() === "") return;
      write(key, { ...read(key), submitting: true });
      const sent = await send(text).catch(() => false);
      // Text typed since is a new draft and stays.
      const draft = read(key);
      write(
        key,
        sent && draft.revision === revision
          ? { ...EMPTY_BOARD_DRAFT, revision: draft.revision + 1 }
          : { ...draft, submitting: false },
      );
    },
  };
}

/** The first message of a board chat. */
export const boardChatDrafts = createBoardDrafts();

/** A note for later. Apart from the chat's, so one box never shows the other's text. */
export const boardNoteDrafts = createBoardDrafts();
