import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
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
  setProjectExpanded,
  type UiState,
  useUiStateStore,
} from "./uiStateStore";

function makeUiState(overrides: Partial<UiState> = {}): UiState {
  return {
    projectExpandedById: {},
    projectOrder: [],
    sidebarProjectScopeKeys: [],
    sidebarExcludedEnvironmentIds: [],
    threadLastVisitedAtById: {},
    defaultAdvertisedEndpointKey: null,
    pullRequestMergeMethod: "merge",
    ...overrides,
  };
}

function projectGroup(workspaceRoot: string, ...environments: string[]) {
  return {
    memberProjects: (environments.length > 0 ? environments : ["local"]).map((env) => ({
      physicalProjectKey: `${env}:${workspaceRoot}`,
      workspaceRoot,
    })),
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

  it.each([
    // Another window moved c to the top after this one showed a, b, c.
    ["keeps another window's move", ["local:c", "local:a", "local:b"], ["c", "b", "a"]],
    [
      "keeps the slot of a project that is not loaded",
      ["local:gone", "local:a"],
      ["gone", "b", "a", "c"],
    ],
  ])("moves a project within the order saved last: %s", (_name, projectOrder, expected) => {
    const groups = [projectGroup("a"), projectGroup("b"), projectGroup("c")];
    const once = reorderProjects(makeUiState({ projectOrder }), groups, 1, 0);

    expect(once.projectOrder).toEqual(expected.map((name) => `local:${name}`));
    expect(reorderProjects(once, groups, 1, 0).projectOrder).toEqual(once.projectOrder);
  });

  it("gives the same order when the same drag past a project is saved twice", () => {
    const groups = [projectGroup("a"), projectGroup("b")];
    const once = reorderProjects(makeUiState(), groups, 0, 1);

    expect(once.projectOrder).toEqual(["local:b", "local:a"]);
    expect(reorderProjects(once, groups, 0, 1).projectOrder).toEqual(once.projectOrder);
  });

  it("moves grouped project members together", () => {
    const groups = [projectGroup("a", "local", "remote"), projectGroup("b"), projectGroup("c")];

    const next = reorderProjects(makeUiState(), groups, 0, 2);

    expect(next.projectOrder).toEqual(["local:b", "local:c", "local:a", "remote:a"]);
  });
});

describe("parsePersistedState", () => {
  it("hydrates raw UI-owned state without server entities", () => {
    const parsed = parsePersistedState({
      sidebarExcludedEnvironmentIds: ["studio", "", " ", "offline-host", "studio"],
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
      sidebarExcludedEnvironmentIds: ["studio", "offline-host"],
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

  it("keeps another tab's preferences and visits when flushing local changes", async () => {
    const tab = Object.assign(new EventTarget(), { localStorage: localStorageStub });
    vi.stubGlobal("window", tab);
    vi.resetModules();
    const { useUiStateStore } = await import("./uiStateStore");
    const local = useUiStateStore.getState();
    const earlier = "2026-02-25T12:30:00.000Z";
    const later = "2026-02-25T12:35:00.000Z";
    local.setProjectExpanded("local", false);
    local.markThreadVisited("local", earlier);
    local.markThreadVisited("shared", earlier);
    local.markThreadUnread("unread", earlier);

    persistState(
      makeUiState({
        pullRequestMergeMethod: "squash",
        projectExpandedById: { other: false },
        threadLastVisitedAtById: { other: later, shared: later, unread: later },
      }),
    );
    tab.dispatchEvent(new Event("beforeunload"));

    expect(JSON.parse(localStorageStub.getItem(PERSISTED_STATE_KEY)!)).toMatchObject({
      pullRequestMergeMethod: "squash",
      projectExpandedById: { local: false, other: false },
      threadLastVisitedAtById: {
        local: earlier,
        other: later,
        shared: later,
        unread: "2026-02-25T12:29:59.999Z",
      },
    });
  });

  it("restores each tab's own project filter after a reload", async () => {
    const openTab = () =>
      Object.assign(new EventTarget(), {
        localStorage: localStorageStub,
        sessionStorage: createLocalStorageStub(),
      });
    const load = async (tab: ReturnType<typeof openTab>) => {
      vi.stubGlobal("window", tab);
      vi.stubGlobal("sessionStorage", tab.sessionStorage);
      vi.resetModules();
      return (await import("./uiStateStore")).useUiStateStore;
    };
    const tabA = openTab();
    const tabB = openTab();

    (await load(tabA)).getState().setSidebarProjectScopeKeys(["project-a"]);
    tabA.dispatchEvent(new Event("beforeunload"));
    (await load(tabB)).getState().setSidebarProjectScopeKeys(["project-b"]);
    tabB.dispatchEvent(new Event("beforeunload"));

    expect((await load(tabB)).getState().sidebarProjectScopeKeys).toEqual(["project-b"]);
    expect((await load(tabA)).getState().sidebarProjectScopeKeys).toEqual(["project-a"]);
  });

  it("persists raw UI preferences including thread visit markers", () => {
    const state = makeUiState({
      sidebarExcludedEnvironmentIds: [EnvironmentId.make("studio")],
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
      sidebarExcludedEnvironmentIds: ["studio"],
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
      persistState(
        makeUiState({ projectOrder: ["theirs"], sidebarProjectScopeKeys: ["their-filter"] }),
      );
      page.dispatchEvent(Object.assign(new Event("storage"), { key: PERSISTED_STATE_KEY }));

      expect(store.getState().projectOrder).toEqual(["theirs"]);
      expect(store.getState().projectExpandedById).toEqual({ mine: false });
      // The project filter stays this window's own.
      expect(store.getState().sidebarProjectScopeKeys).toEqual([]);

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
