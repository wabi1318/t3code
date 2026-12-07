import { ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  foldUiStateChanges,
  markThreadUnread,
  markThreadVisited,
  parsePersistedState,
  PERSISTED_STATE_KEY,
  type PersistedUiState,
  persistState,
  persistUiStateChanges,
  reorderProjects,
  reorderProjectsOnLatest,
  setProjectExpanded,
  type UiState,
  useUiStateStore,
} from "./uiStateStore";

function makeUiState(overrides: Partial<UiState> = {}): UiState {
  return {
    projectExpandedById: {},
    projectOrder: [],
    sidebarProjectScopeKeys: [],
    threadLastVisitedAtById: {},
    defaultAdvertisedEndpointKey: null,
    pullRequestMergeMethod: "merge",
    ...overrides,
  };
}

describe("uiStateStore pure functions", () => {
  it("stores server timestamps without moving visit state backwards", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState();
    const visited = markThreadVisited(initialState, threadId, "2026-02-25T12:30:00.700Z");

    expect(visited.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:30:00.700Z");
    expect(markThreadVisited(visited, threadId, "2026-02-25T12:30:00.000Z")).toBe(visited);
    expect(markThreadVisited(visited, threadId, "not-a-date")).toBe(visited);
  });

  it("marks a completed thread unread using the server completion timestamp", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState({
      threadLastVisitedAtById: {
        [threadId]: "2026-02-25T12:35:00.000Z",
      },
    });

    const next = markThreadUnread(initialState, threadId, "2026-02-25T12:30:00.000Z");

    expect(next.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:29:59.999Z");
    expect(markThreadUnread(next, threadId, null)).toBe(next);
  });

  it("folds changes into one that leaves other windows' changes alone", () => {
    const from = makeUiState({
      threadLastVisitedAtById: { "environment:one": "2026-02-25T12:00:00.000Z" },
    });
    const folded = foldUiStateChanges(
      [
        (state) => setProjectExpanded(state, "a", false),
        (state) => markThreadVisited(state, "environment:two", "2026-02-25T12:05:00.000Z"),
      ],
      from,
    );
    // Since then another window expanded project b and visited thread one again.
    const latest = makeUiState({
      projectExpandedById: { b: true },
      threadLastVisitedAtById: { "environment:one": "2026-02-25T12:10:00.000Z" },
    });

    expect(folded(latest)).toEqual(
      makeUiState({
        projectExpandedById: { a: false, b: true },
        threadLastVisitedAtById: {
          "environment:one": "2026-02-25T12:10:00.000Z",
          "environment:two": "2026-02-25T12:05:00.000Z",
        },
      }),
    );
  });

  it.each([
    ["nothing", "2026-02-25T12:00:00.000Z"],
    ["a later visit", "2026-02-25T12:10:00.000Z"],
  ])("keeps a folded mark-unread when another window recorded %s", (_name, visitedAt) => {
    const from = makeUiState({
      threadLastVisitedAtById: { "environment:one": "2026-02-25T12:00:00.000Z" },
    });
    const folded = foldUiStateChanges(
      [(state) => markThreadUnread(state, "environment:one", "2026-02-25T11:00:00.000Z")],
      from,
    );

    expect(
      folded(makeUiState({ threadLastVisitedAtById: { "environment:one": visitedAt } }))
        .threadLastVisitedAtById,
    ).toEqual({ "environment:one": "2026-02-25T10:59:59.999Z" });
  });

  it("moves a project within the order saved last, keeping another window's move", () => {
    // Another window moved c to the top after this one showed a, b, c.
    const latest = makeUiState({ projectOrder: ["c", "a", "b"] });

    expect(reorderProjectsOnLatest(latest, ["a", "b", "c"], ["b"], ["a"]).projectOrder).toEqual([
      "c",
      "b",
      "a",
    ]);
  });

  it("drops order keys no shown project uses when moving a project", () => {
    const migrated = makeUiState({ projectOrder: ["legacy-project-cwd:/old", "a", "b"] });

    expect(reorderProjectsOnLatest(migrated, ["a", "b"], ["b"], ["a"]).projectOrder).toEqual([
      "b",
      "a",
    ]);
  });

  it("gives the same order when the same drag is saved twice", () => {
    const once = reorderProjectsOnLatest(makeUiState(), ["a", "b"], ["a"], ["b"]);

    expect(once.projectOrder).toEqual(["b", "a"]);
    expect(reorderProjectsOnLatest(once, ["a", "b"], ["a"], ["b"]).projectOrder).toEqual([
      "b",
      "a",
    ]);
  });

  it("moves grouped project members together", () => {
    const keyALocal = "env-local:proj-a";
    const keyARemote = "env-remote:proj-a";
    const keyB = "env-local:proj-b";
    const keyC = "env-local:proj-c";
    const currentOrder = [keyALocal, keyARemote, keyB, keyC];

    const next = reorderProjects(makeUiState(), currentOrder, [keyALocal, keyARemote], [keyC]);

    expect(next.projectOrder).toEqual([keyB, keyC, keyALocal, keyARemote]);
  });
});

describe("parsePersistedState", () => {
  it("hydrates raw UI-owned state without server entities", () => {
    const parsed = parsePersistedState({
      projectExpandedById: {
        logical: false,
        invalid: "no" as unknown as boolean,
      },
      projectOrder: ["physical-b", "", "physical-a", "physical-b"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
        invalid: "not-a-date",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    expect(parsed).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
      sidebarProjectScopeKeys: [],
      pullRequestMergeMethod: "merge",
    });
  });
});

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    clear: () => {
      store.clear();
    },
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

describe("uiStateStore persistence", () => {
  let localStorageStub: Storage;

  beforeEach(() => {
    localStorageStub = createLocalStorageStub();
    vi.stubGlobal("window", { localStorage: localStorageStub });
    vi.stubGlobal("localStorage", localStorageStub);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists raw UI preferences including thread visit markers", () => {
    const state = makeUiState({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    persistState(state);

    const persisted = JSON.parse(
      localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
    ) as PersistedUiState;
    expect(persisted).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
      sidebarProjectScopeKeys: [],
      sidebarProjectScopeKey: null,
      pullRequestMergeMethod: "merge",
    });
    expect(parsePersistedState(persisted)).toEqual({
      ...state,
    });
  });

  it("replays this window's changes over what another window saved since", () => {
    // Another window reordered projects and visited the thread after its last run completed.
    persistState(
      makeUiState({
        projectOrder: ["b", "a"],
        threadLastVisitedAtById: { "environment:one": "2026-02-25T12:10:00.000Z" },
      }),
    );

    const result = persistUiStateChanges(
      [
        (state) => setProjectExpanded(state, "a", false),
        (state) => markThreadUnread(state, "environment:one", "2026-02-25T12:00:00.000Z"),
      ],
      makeUiState(),
    );

    const expected = makeUiState({
      projectOrder: ["b", "a"],
      projectExpandedById: { a: false },
      threadLastVisitedAtById: { "environment:one": "2026-02-25T11:59:59.999Z" },
    });
    expect(result?.saved).toEqual(expected);
    expect(
      parsePersistedState(
        JSON.parse(localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}") as PersistedUiState,
      ),
    ).toEqual(expected);
  });

  it("reports a failed write so the changes stay unsaved", () => {
    vi.spyOn(localStorageStub, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    expect(
      persistUiStateChanges([(state) => setProjectExpanded(state, "a", false)], makeUiState()),
    ).toBeNull();
  });

  it("retries after failed writes, keeping the first of many unsaved changes", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", {});
    try {
      const setItem = vi.spyOn(localStorageStub, "setItem").mockImplementation(() => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      });
      const changes = ["first", ...Array.from({ length: 250 }, (_, index) => `project-${index}`)];
      for (const project of changes) useUiStateStore.getState().setProjectExpanded(project, false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(localStorageStub.getItem(PERSISTED_STATE_KEY)).toBeNull();

      // Storage accepts writes again, and another window saves before the retry.
      setItem.mockRestore();
      persistState(makeUiState({ projectOrder: ["other"] }));
      useUiStateStore.setState({ projectExpandedById: {} });
      await vi.advanceTimersByTimeAsync(6_000);

      const saved = parsePersistedState(
        JSON.parse(localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}") as PersistedUiState,
      );
      expect(saved.projectOrder).toEqual(["other"]);
      expect(saved.projectExpandedById).toEqual(
        Object.fromEntries(changes.map((project) => [project, false])),
      );
      // Saving shows the other window's change, without putting back what this one showed before.
      expect(useUiStateStore.getState().projectOrder).toEqual(["other"]);
      expect(useUiStateStore.getState().projectExpandedById).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows another window's save with this window's unsaved changes on top", async () => {
    vi.useFakeTimers();
    const page = Object.assign(new EventTarget(), { localStorage: localStorageStub });
    vi.stubGlobal("window", page);
    vi.stubGlobal("navigator", {});
    vi.resetModules();
    try {
      // The store listens to the page it loads in.
      const { useUiStateStore: store } = await import("./uiStateStore");
      store.getState().setProjectExpanded("mine", false);
      persistState(makeUiState({ projectOrder: ["theirs"] }));
      page.dispatchEvent(Object.assign(new Event("storage"), { key: PERSISTED_STATE_KEY }));

      expect(store.getState().projectOrder).toEqual(["theirs"]);
      expect(store.getState().projectExpandedById).toEqual({ mine: false });

      // Clearing all storage reports no key.
      localStorageStub.clear();
      page.dispatchEvent(Object.assign(new Event("storage"), { key: null }));
      expect(store.getState().projectOrder).toEqual([]);
      expect(store.getState().projectExpandedById).toEqual({ mine: false });
    } finally {
      vi.useRealTimers();
      vi.resetModules();
    }
  });
});
