import { Debouncer } from "@tanstack/react-pacer";
import { PullRequestMergeMethod } from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { normalizeProjectPathForComparison } from "@t3tools/client-runtime/state/projects";

import { acquireSharedLock } from "./lib/sharedLock";

export const PERSISTED_STATE_KEY = "t3code:ui-state:v1";
const THREAD_CHANGED_FILES_EXPANSION_VERSION = 2;
const LEGACY_PERSISTED_STATE_KEYS = [
  "t3code:renderer-state:v8",
  "t3code:renderer-state:v7",
  "t3code:renderer-state:v6",
  "t3code:renderer-state:v5",
  "t3code:renderer-state:v4",
  "t3code:renderer-state:v3",
  "codething:renderer-state:v4",
  "codething:renderer-state:v3",
  "codething:renderer-state:v2",
  "codething:renderer-state:v1",
] as const;

export interface PersistedUiState {
  projectExpandedById?: Record<string, boolean>;
  projectOrder?: string[];
  threadLastVisitedAtById?: Record<string, string>;
  collapsedProjectCwds?: string[];
  expandedProjectCwds?: string[];
  projectOrderCwds?: string[];
  defaultAdvertisedEndpointKey?: string | null;
  sidebarProjectScopeKey?: string | null;
  sidebarProjectScopeKeys?: string[];
  threadChangedFilesExpansionVersion?: number;
  threadChangedFilesExpandedById?: Record<string, Record<string, boolean>>;
  pullRequestMergeMethod?: string;
}

export interface UiProjectState {
  projectExpandedById: Record<string, boolean>;
  projectOrder: string[];
  sidebarProjectScopeKeys: string[];
}

export interface UiThreadState {
  threadLastVisitedAtById: Record<string, string>;
  threadChangedFilesExpandedById: Record<string, Record<string, boolean>>;
}

export interface UiEndpointState {
  defaultAdvertisedEndpointKey: string | null;
}

export interface UiPullRequestState {
  pullRequestMergeMethod: PullRequestMergeMethod;
}

export interface UiState
  extends UiProjectState, UiThreadState, UiEndpointState, UiPullRequestState {}

const initialState: UiState = {
  projectExpandedById: {},
  projectOrder: [],
  sidebarProjectScopeKeys: [],
  threadLastVisitedAtById: {},
  threadChangedFilesExpandedById: {},
  defaultAdvertisedEndpointKey: null,
  pullRequestMergeMethod: "merge",
};

const LEGACY_PROJECT_CWD_PREFERENCE_PREFIX = "legacy-project-cwd:";
const LEGACY_PROJECT_EXPANSION_DEFAULT_KEY = "legacy-project-expansion-default";
let legacyKeysCleanedUp = false;

export function legacyProjectCwdPreferenceKey(cwd: string): string {
  return `${LEGACY_PROJECT_CWD_PREFERENCE_PREFIX}${normalizeProjectPathForComparison(cwd)}`;
}

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [
    ...new Set(
      value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0),
    ),
  ];
}

function sanitizeBooleanRecord(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object") {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, boolean] => entry[0].length > 0 && typeof entry[1] === "boolean",
    ),
  );
}

function sanitizeOptionalKey(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

const isPullRequestMergeMethod = Schema.is(PullRequestMergeMethod);

function sanitizeTimestampRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] =>
        entry[0].length > 0 &&
        typeof entry[1] === "string" &&
        entry[1].length > 0 &&
        Number.isFinite(Date.parse(entry[1])),
    ),
  );
}

export function parsePersistedState(parsed: PersistedUiState): UiState {
  const projectExpandedById =
    parsed.projectExpandedById === undefined
      ? (() => {
          const migrated: Record<string, boolean> = {};
          const collapsedProjectCwds = sanitizeStringArray(parsed.collapsedProjectCwds);
          const expandedProjectCwds = sanitizeStringArray(parsed.expandedProjectCwds);
          for (const cwd of collapsedProjectCwds) {
            migrated[legacyProjectCwdPreferenceKey(cwd)] = false;
          }
          for (const cwd of expandedProjectCwds) {
            migrated[legacyProjectCwdPreferenceKey(cwd)] = true;
          }
          if (!Array.isArray(parsed.collapsedProjectCwds) && expandedProjectCwds.length > 0) {
            migrated[LEGACY_PROJECT_EXPANSION_DEFAULT_KEY] = false;
          }
          return migrated;
        })()
      : sanitizeBooleanRecord(parsed.projectExpandedById);
  const projectOrder =
    parsed.projectOrder === undefined
      ? sanitizeStringArray(parsed.projectOrderCwds).map(legacyProjectCwdPreferenceKey)
      : sanitizeStringArray(parsed.projectOrder);

  return {
    projectExpandedById,
    projectOrder,
    threadLastVisitedAtById: sanitizeTimestampRecord(parsed.threadLastVisitedAtById),
    threadChangedFilesExpandedById:
      parsed.threadChangedFilesExpansionVersion === THREAD_CHANGED_FILES_EXPANSION_VERSION
        ? sanitizePersistedThreadChangedFilesExpanded(parsed.threadChangedFilesExpandedById)
        : {},
    defaultAdvertisedEndpointKey: sanitizeOptionalKey(parsed.defaultAdvertisedEndpointKey),
    sidebarProjectScopeKeys: sanitizeStringArray(
      parsed.sidebarProjectScopeKeys ?? [parsed.sidebarProjectScopeKey],
    ),
    pullRequestMergeMethod: isPullRequestMergeMethod(parsed.pullRequestMergeMethod)
      ? parsed.pullRequestMergeMethod
      : initialState.pullRequestMergeMethod,
  };
}

/** The stored state, or null when the stored JSON is malformed. */
function readStoredUiState(): UiState | null {
  if (typeof window === "undefined") {
    return initialState;
  }
  try {
    const raw = window.localStorage.getItem(PERSISTED_STATE_KEY);
    if (!raw) {
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        const legacyRaw = window.localStorage.getItem(legacyKey);
        if (!legacyRaw) {
          continue;
        }
        return parsePersistedState(JSON.parse(legacyRaw) as PersistedUiState);
      }
      return initialState;
    }
    return parsePersistedState(JSON.parse(raw) as PersistedUiState);
  } catch {
    return null;
  }
}

function readPersistedState(): UiState {
  return readStoredUiState() ?? initialState;
}

function sanitizePersistedThreadChangedFilesExpanded(
  value: PersistedUiState["threadChangedFilesExpandedById"],
): Record<string, Record<string, boolean>> {
  if (!value || typeof value !== "object") {
    return {};
  }

  const nextState: Record<string, Record<string, boolean>> = {};
  for (const [threadId, turns] of Object.entries(value)) {
    if (!threadId || !turns || typeof turns !== "object") {
      continue;
    }

    const nextTurns: Record<string, boolean> = {};
    for (const [turnId, expanded] of Object.entries(turns)) {
      if (turnId && typeof expanded === "boolean") {
        nextTurns[turnId] = expanded;
      }
    }

    if (Object.keys(nextTurns).length > 0) {
      nextState[threadId] = nextTurns;
    }
  }

  return nextState;
}

export function persistState(state: UiState): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    window.localStorage.setItem(
      PERSISTED_STATE_KEY,
      JSON.stringify({
        projectExpandedById: state.projectExpandedById,
        projectOrder: state.projectOrder,
        threadLastVisitedAtById: state.threadLastVisitedAtById,
        defaultAdvertisedEndpointKey: state.defaultAdvertisedEndpointKey,
        sidebarProjectScopeKeys: state.sidebarProjectScopeKeys,
        // Older clients read only this field.
        sidebarProjectScopeKey:
          state.sidebarProjectScopeKeys.length === 1
            ? (state.sidebarProjectScopeKeys[0] ?? null)
            : null,
        threadChangedFilesExpansionVersion: THREAD_CHANGED_FILES_EXPANSION_VERSION,
        threadChangedFilesExpandedById: state.threadChangedFilesExpandedById,
        pullRequestMergeMethod: state.pullRequestMergeMethod,
      } satisfies PersistedUiState),
    );
    if (!legacyKeysCleanedUp) {
      legacyKeysCleanedUp = true;
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        window.localStorage.removeItem(legacyKey);
      }
    }
    return true;
  } catch {
    return false;
  }
}

type UiStateChange = (state: UiState) => UiState;

// Windows and tabs share one stored entry, so each saves its own changes as operations replayed
// in order over what is stored at that moment, never its whole copy over another's save.
const pendingUiStateChanges: UiStateChange[] = [];
// The stored state as last read or saved, used when the stored entry cannot be read.
let lastStoredUiState: UiState = readPersistedState();

/** Replays `changes` over what is stored now and saves the result; null if the write fails. */
export function persistUiStateChanges(
  changes: ReadonlyArray<UiStateChange>,
  unreadableFallback: UiState,
): UiState | null {
  const next = changes.reduce(
    (state, change) => change(state),
    readStoredUiState() ?? unreadableFallback,
  );
  return persistState(next) ? next : null;
}

const UI_STATE_LOCK = "t3code:ui-state";
// Storage that keeps refusing writes, such as a full quota, must not grow the replay without end.
const MAX_UNSAVED_UI_STATE_CHANGES = 200;
const UI_STATE_KEYS = Object.keys(initialState) as Array<keyof UiState>;

// Only changed slices get new values, so selectors on the others do not re-render.
function showUiState(next: UiState): void {
  const current = useUiStateStore.getState();
  const changed: Partial<UiState> = {};
  for (const key of UI_STATE_KEYS) {
    if (!Equal.equals(current[key], next[key])) Object.assign(changed, { [key]: next[key] });
  }
  if (Object.keys(changed).length > 0) useUiStateStore.setState(changed);
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Applies what changed from `before` to `after` onto `current`, entry by entry through nested
// records such as the changed-files turns of each thread. `keep` decides a single value.
function applyRecordChanges(
  current: unknown,
  before: unknown,
  after: unknown,
  keep: (current: unknown, after: unknown) => unknown = (_current, value) => value,
): unknown {
  if (!isPlainRecord(after) || !isPlainRecord(before) || !isPlainRecord(current)) {
    return keep(current, after);
  }
  const merged = { ...current };
  for (const entry of new Set([...Object.keys(after), ...Object.keys(before)])) {
    if (Equal.equals(after[entry], before[entry])) continue;
    if (after[entry] === undefined) delete merged[entry];
    else
      merged[entry] = applyRecordChanges(current[entry], before[entry] ?? {}, after[entry], keep);
  }
  return merged;
}

// A visit recorded since in another window is newer than a folded one, as in markThreadVisited.
const keepLaterVisit = (current: unknown, value: unknown) =>
  typeof current === "string" &&
  typeof value === "string" &&
  Date.parse(current) > Date.parse(value)
    ? current
    : value;

/**
 * One change with the net effect of `changes` made on `from`: it sets only the fields, and the
 * entries of record fields, that they changed, so it still leaves other windows' changes alone.
 */
export function foldUiStateChanges(
  changes: ReadonlyArray<UiStateChange>,
  from: UiState,
): UiStateChange {
  const after = changes.reduce((state, change) => change(state), from);
  return (state) => {
    const next: Record<string, unknown> = { ...state };
    for (const key of UI_STATE_KEYS) {
      const before = from[key];
      const value = after[key];
      if (Equal.equals(value, before)) continue;
      next[key] = applyRecordChanges(
        state[key],
        before,
        value,
        key === "threadLastVisitedAtById" ? keepLaterVisit : undefined,
      );
    }
    return next as unknown as UiState;
  };
}

function savePendingUiStateChanges(): void {
  // Without a window there is no storage to save to or retry against.
  if (typeof window === "undefined") pendingUiStateChanges.length = 0;
  if (pendingUiStateChanges.length === 0) return;
  const changes = pendingUiStateChanges.splice(0);
  const saved = persistUiStateChanges(changes, lastStoredUiState);
  if (saved === null) {
    // A failed write keeps the changes and tries again later, folding the oldest into one.
    retryUiStateSave();
    const overflow = changes.length - MAX_UNSAVED_UI_STATE_CHANGES + 1;
    pendingUiStateChanges.unshift(
      ...(overflow > 1
        ? [
            foldUiStateChanges(changes.slice(0, overflow), lastStoredUiState),
            ...changes.slice(overflow),
          ]
        : changes),
    );
    return;
  }
  lastStoredUiState = saved;
  showUiState(saved);
}

const UI_STATE_SAVE_RETRY_MS = 5_000;
let uiStateSaveRetry: ReturnType<typeof setTimeout> | undefined;
function retryUiStateSave(): void {
  if (uiStateSaveRetry !== undefined) return;
  uiStateSaveRetry = setTimeout(() => {
    uiStateSaveRetry = undefined;
    debouncedSaveUiState.maybeExecute();
  }, UI_STATE_SAVE_RETRY_MS);
}

const debouncedSaveUiState = new Debouncer(
  () => {
    void acquireSharedLock(UI_STATE_LOCK)
      .then((release) => {
        try {
          savePendingUiStateChanges();
        } finally {
          release();
        }
      })
      .catch(() => undefined);
  },
  { wait: 500 },
);

export function markThreadVisited(state: UiState, threadId: string, visitedAt: string): UiState {
  const visitedAtMs = Date.parse(visitedAt);
  if (!Number.isFinite(visitedAtMs)) {
    return state;
  }
  const previousVisitedAt = state.threadLastVisitedAtById[threadId];
  const previousVisitedAtMs = previousVisitedAt ? Date.parse(previousVisitedAt) : NaN;
  if (
    Number.isFinite(previousVisitedAtMs) &&
    Number.isFinite(visitedAtMs) &&
    previousVisitedAtMs >= visitedAtMs
  ) {
    return state;
  }
  return {
    ...state,
    threadLastVisitedAtById: {
      ...state.threadLastVisitedAtById,
      [threadId]: visitedAt,
    },
  };
}

export function markThreadUnread(
  state: UiState,
  threadId: string,
  latestTurnCompletedAt: string | null | undefined,
): UiState {
  if (!latestTurnCompletedAt) {
    return state;
  }
  const latestTurnCompletedAtMs = Date.parse(latestTurnCompletedAt);
  if (Number.isNaN(latestTurnCompletedAtMs)) {
    return state;
  }
  const unreadVisitedAt = new Date(latestTurnCompletedAtMs - 1).toISOString();
  if (state.threadLastVisitedAtById[threadId] === unreadVisitedAt) {
    return state;
  }
  return {
    ...state,
    threadLastVisitedAtById: {
      ...state.threadLastVisitedAtById,
      [threadId]: unreadVisitedAt,
    },
  };
}

function setThreadChangedFilesExpanded(
  state: UiState,
  threadId: string,
  turnId: string,
  expanded: boolean,
): UiState {
  const currentThreadState = state.threadChangedFilesExpandedById[threadId] ?? {};
  if (currentThreadState[turnId] === expanded) {
    return state;
  }

  return {
    ...state,
    threadChangedFilesExpandedById: {
      ...state.threadChangedFilesExpandedById,
      [threadId]: {
        ...currentThreadState,
        [turnId]: expanded,
      },
    },
  };
}

function setDefaultAdvertisedEndpointKey(state: UiState, key: string | null): UiState {
  const nextKey = key && key.length > 0 ? key : null;
  if (state.defaultAdvertisedEndpointKey === nextKey) {
    return state;
  }
  return {
    ...state,
    defaultAdvertisedEndpointKey: nextKey,
  };
}

function setSidebarProjectScopeKeys(state: UiState, projectKeys: readonly string[]): UiState {
  const nextKeys = sanitizeStringArray(projectKeys);
  if (
    nextKeys.length === state.sidebarProjectScopeKeys.length &&
    nextKeys.every((key, index) => key === state.sidebarProjectScopeKeys[index])
  ) {
    return state;
  }
  return {
    ...state,
    sidebarProjectScopeKeys: nextKeys,
  };
}

function setPullRequestMergeMethod(state: UiState, method: PullRequestMergeMethod): UiState {
  return state.pullRequestMergeMethod === method
    ? state
    : { ...state, pullRequestMergeMethod: method };
}

export function resolveProjectExpanded(
  projectExpandedById: Readonly<Record<string, boolean>>,
  preferenceKeys: readonly string[],
): boolean {
  for (const key of preferenceKeys) {
    const expanded = projectExpandedById[key];
    if (expanded !== undefined) {
      return expanded;
    }
  }
  return projectExpandedById[LEGACY_PROJECT_EXPANSION_DEFAULT_KEY] ?? true;
}

export function setProjectExpanded(
  state: UiState,
  projectIds: string | readonly string[],
  expanded: boolean,
): UiState {
  const ids = typeof projectIds === "string" ? [projectIds] : projectIds;
  const nextEntries = ids.filter((projectId) => state.projectExpandedById[projectId] !== expanded);
  if (nextEntries.length === 0) {
    return state;
  }
  const projectExpandedById = { ...state.projectExpandedById };
  for (const projectId of nextEntries) {
    projectExpandedById[projectId] = expanded;
  }
  return {
    ...state,
    projectExpandedById,
  };
}

export function reorderProjects(
  state: UiState,
  currentProjectOrder: readonly string[],
  draggedProjectIds: readonly string[],
  targetProjectIds: readonly string[],
): UiState {
  if (draggedProjectIds.length === 0) {
    return state;
  }
  const draggedSet = new Set(draggedProjectIds);
  const targetSet = new Set(targetProjectIds);
  if (draggedProjectIds.every((id) => targetSet.has(id))) {
    return state;
  }

  const originalTargetIndex = currentProjectOrder.findIndex((id) => targetSet.has(id));
  if (originalTargetIndex < 0) {
    return state;
  }

  const projectOrder = [...currentProjectOrder];

  const removed: string[] = [];
  let draggedBeforeTarget = 0;
  for (let i = projectOrder.length - 1; i >= 0; i--) {
    if (draggedSet.has(projectOrder[i]!)) {
      removed.unshift(projectOrder.splice(i, 1)[0]!);
      if (i < originalTargetIndex) {
        draggedBeforeTarget++;
      }
    }
  }
  if (removed.length === 0) {
    return state;
  }

  const insertIndex = originalTargetIndex - Math.max(0, draggedBeforeTarget - 1);
  projectOrder.splice(insertIndex, 0, ...removed);
  return {
    ...state,
    projectOrder,
  };
}

/**
 * Places the dragged projects before or after the target, as the drag on `shownProjectOrder`
 * did, within the order saved last. A move another window saved first then stays, and the same
 * drag saved twice gives the same order. Ids no shown project uses, such as keys from an older
 * version, are dropped from the order, as a fresh drag did before.
 */
export function reorderProjectsOnLatest(
  state: UiState,
  shownProjectOrder: readonly string[],
  draggedProjectIds: readonly string[],
  targetProjectIds: readonly string[],
): UiState {
  const dragged = new Set(draggedProjectIds);
  const targets = new Set(targetProjectIds);
  const shownTargetIndex = shownProjectOrder.findIndex((id) => targets.has(id));
  if (shownTargetIndex < 0 || draggedProjectIds.every((id) => targets.has(id))) return state;
  const placeAfter = shownProjectOrder.some(
    (id, index) => index < shownTargetIndex && dragged.has(id),
  );
  const shown = new Set(shownProjectOrder);
  const order = [
    ...state.projectOrder.filter((id) => shown.has(id)),
    ...shownProjectOrder.filter((id) => !state.projectOrder.includes(id)),
  ];
  const moved = order.filter((id) => dragged.has(id));
  const rest = order.filter((id) => !dragged.has(id));
  const targetIndexes = rest.flatMap((id, index) => (targets.has(id) ? [index] : []));
  if (moved.length === 0 || targetIndexes.length === 0) return state;
  const insertAt = placeAfter ? targetIndexes.at(-1)! + 1 : targetIndexes[0]!;
  const projectOrder = [...rest.slice(0, insertAt), ...moved, ...rest.slice(insertAt)];
  return Equal.equals(projectOrder, state.projectOrder) ? state : { ...state, projectOrder };
}

interface UiStateStore extends UiState {
  markThreadVisited: (threadId: string, visitedAt: string) => void;
  markThreadUnread: (threadId: string, latestTurnCompletedAt: string | null | undefined) => void;
  setThreadChangedFilesExpanded: (threadId: string, turnId: string, expanded: boolean) => void;
  setDefaultAdvertisedEndpointKey: (key: string | null) => void;
  setSidebarProjectScopeKeys: (projectKeys: readonly string[]) => void;
  setPullRequestMergeMethod: (method: PullRequestMergeMethod) => void;
  setProjectExpanded: (projectIds: string | readonly string[], expanded: boolean) => void;
  reorderProjects: (
    currentProjectOrder: readonly string[],
    draggedProjectIds: readonly string[],
    targetProjectIds: readonly string[],
  ) => void;
}

export const useUiStateStore = create<UiStateStore>((set) => {
  const change = (update: UiStateChange) => {
    pendingUiStateChanges.push(update);
    set((state) => update(state));
    debouncedSaveUiState.maybeExecute();
  };
  return {
    ...lastStoredUiState,
    markThreadVisited: (threadId, visitedAt) =>
      change((state) => markThreadVisited(state, threadId, visitedAt)),
    markThreadUnread: (threadId, latestTurnCompletedAt) =>
      change((state) => markThreadUnread(state, threadId, latestTurnCompletedAt)),
    setThreadChangedFilesExpanded: (threadId, turnId, expanded) =>
      change((state) => setThreadChangedFilesExpanded(state, threadId, turnId, expanded)),
    setDefaultAdvertisedEndpointKey: (key) =>
      change((state) => setDefaultAdvertisedEndpointKey(state, key)),
    setSidebarProjectScopeKeys: (projectKeys) =>
      change((state) => setSidebarProjectScopeKeys(state, projectKeys)),
    setPullRequestMergeMethod: (method) =>
      change((state) => setPullRequestMergeMethod(state, method)),
    setProjectExpanded: (projectIds, expanded) =>
      change((state) => setProjectExpanded(state, projectIds, expanded)),
    reorderProjects: (currentProjectOrder, draggedProjectIds, targetProjectIds) =>
      change((state) =>
        reorderProjectsOnLatest(state, currentProjectOrder, draggedProjectIds, targetProjectIds),
      ),
  };
});

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  // A closing page cannot wait for the lock, so it saves at once. Another tab saving in the same
  // instant can still drop these last changes; waiting would lose them every time instead.
  window.addEventListener("beforeunload", () => {
    debouncedSaveUiState.cancel();
    savePendingUiStateChanges();
  });
  // Shows another window's save with this window's unsaved changes replayed on top. It reads what
  // is stored now, since the event can be older, such as one before this window's own save.
  window.addEventListener("storage", (event) => {
    if (event.key !== PERSISTED_STATE_KEY) return;
    const stored = readStoredUiState();
    if (stored === null) return;
    lastStoredUiState = stored;
    showUiState(pendingUiStateChanges.reduce((state, change) => change(state), stored));
  });
}
