import { Debouncer } from "@tanstack/react-pacer";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PullRequestMergeMethod } from "@t3tools/contracts/pullRequest";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { normalizeProjectPathForComparison } from "@t3tools/client-runtime/state/projects";

import { acquireSharedLock } from "./lib/sharedLock";

export const PERSISTED_STATE_KEY = "t3code:ui-state:v1";
const TAB_PROJECT_SCOPE_KEY = "t3code:sidebar-project-scope:v1";
const isEnvironmentId = Schema.is(EnvironmentId);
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
  sidebarExcludedEnvironmentIds?: string[];
  pullRequestMergeMethod?: string;
}

export interface UiProjectState {
  projectExpandedById: Record<string, boolean>;
  projectOrder: string[];
  sidebarProjectScopeKeys: string[];
  sidebarExcludedEnvironmentIds: EnvironmentId[];
}

export interface UiThreadState {
  threadLastVisitedAtById: Record<string, string>;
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
  sidebarExcludedEnvironmentIds: [],
  threadLastVisitedAtById: {},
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
    defaultAdvertisedEndpointKey: sanitizeOptionalKey(parsed.defaultAdvertisedEndpointKey),
    sidebarExcludedEnvironmentIds: sanitizeStringArray(parsed.sidebarExcludedEnvironmentIds).filter(
      isEnvironmentId,
    ),
    sidebarProjectScopeKeys: sanitizeStringArray(
      parsed.sidebarProjectScopeKeys ?? [parsed.sidebarProjectScopeKey],
    ),
    pullRequestMergeMethod: isPullRequestMergeMethod(parsed.pullRequestMergeMethod)
      ? parsed.pullRequestMergeMethod
      : initialState.pullRequestMergeMethod,
  };
}

function decodePersistedState(raw: string): UiState {
  try {
    return parsePersistedState(JSON.parse(raw) as PersistedUiState);
  } catch {
    return initialState;
  }
}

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
        return decodePersistedState(legacyRaw);
      }
      return initialState;
    }
    return decodePersistedState(raw);
  } catch {
    return null;
  }
}

function readPersistedState(): UiState {
  return readStoredUiState() ?? initialState;
}

function writeTabProjectScope(projectKeys: readonly string[]): void {
  try {
    window.sessionStorage.setItem(TAB_PROJECT_SCOPE_KEY, JSON.stringify(projectKeys));
  } catch {}
}

// Each tab keeps its own project filter across reloads. The shared copy seeds
// new tabs and app launches, where sessionStorage starts empty.
function withTabProjectScope(shared: UiState): UiState {
  try {
    const raw = window.sessionStorage.getItem(TAB_PROJECT_SCOPE_KEY);
    if (raw !== null) {
      return { ...shared, sidebarProjectScopeKeys: sanitizeStringArray(JSON.parse(raw)) };
    }
  } catch {}
  writeTabProjectScope(shared.sidebarProjectScopeKeys);
  return shared;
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
        sidebarExcludedEnvironmentIds: state.sidebarExcludedEnvironmentIds,
        // Older clients read only this field.
        sidebarProjectScopeKey:
          state.sidebarProjectScopeKeys.length === 1
            ? (state.sidebarProjectScopeKeys[0] ?? null)
            : null,
        pullRequestMergeMethod: state.pullRequestMergeMethod,
      } satisfies PersistedUiState),
    );
  } catch {
    return false;
  }
  if (!legacyKeysCleanedUp) {
    try {
      legacyKeysCleanedUp = true;
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        window.localStorage.removeItem(legacyKey);
      }
    } catch {}
  }
  return true;
}

function advancesVisit(previous: string | undefined, visitedAt: string): boolean {
  const visitedAtMs = Date.parse(visitedAt);
  const previousMs = previous ? Date.parse(previous) : NaN;
  return Number.isFinite(visitedAtMs) && (!Number.isFinite(previousMs) || visitedAtMs > previousMs);
}
type UiStateChange = (state: UiState) => UiState;

// Windows and tabs share one stored entry, so each saves its own changes as operations replayed
// in order over what is stored at that moment, never its whole copy over another's save.
const pendingUiStateChanges: UiStateChange[] = [];
// The stored state as last read or saved, used when the stored entry cannot be read.
let lastStoredUiState: UiState = readPersistedState();

/**
 * Replays `changes` over what is stored now and saves the result, returned with what was stored
 * before; null if the write fails.
 */
export function persistUiStateChanges(
  changes: ReadonlyArray<UiStateChange>,
  unreadableFallback: UiState,
): { readonly before: UiState; readonly saved: UiState } | null {
  const before = readStoredUiState() ?? unreadableFallback;
  const saved = changes.reduce((state, change) => change(state), before);
  return persistState(saved) ? { before, saved } : null;
}

const UI_STATE_LOCK = "t3code:ui-state";
// Storage that keeps refusing writes, such as a full quota, must not grow the replay without end.
const MAX_UNSAVED_UI_STATE_CHANGES = 200;
const UI_STATE_KEYS = Object.keys(initialState) as Array<keyof UiState>;
// The project filter belongs to the tab, so another window's save never changes the one shown.
const SHARED_UI_STATE_KEYS = UI_STATE_KEYS.filter((key) => key !== "sidebarProjectScopeKeys");

// Only changed slices get new values, so selectors on the others do not re-render.
function showUiState(
  next: UiState,
  keys: ReadonlyArray<keyof UiState> = SHARED_UI_STATE_KEYS,
): void {
  const current = useUiStateStore.getState();
  const changed: Partial<UiState> = {};
  for (const key of keys) {
    if (!Equal.equals(current[key], next[key])) Object.assign(changed, { [key]: next[key] });
  }
  if (Object.keys(changed).length > 0) useUiStateStore.setState(changed);
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Applies what changed from `before` to `after` onto `current`, entry by entry for records. `keep`
// decides a single value.
function applyRecordChanges(
  current: unknown,
  before: unknown,
  after: unknown,
  keep: (current: unknown, after: unknown, before: unknown) => unknown = (_current, value) => value,
): unknown {
  if (!isPlainRecord(after) || !isPlainRecord(before) || !isPlainRecord(current)) return after;
  const merged = { ...current };
  for (const entry of new Set([...Object.keys(after), ...Object.keys(before)])) {
    if (Equal.equals(after[entry], before[entry])) continue;
    if (after[entry] === undefined) delete merged[entry];
    else merged[entry] = keep(current[entry], after[entry], before[entry]);
  }
  return merged;
}

const isLater = (time: unknown, than: unknown) =>
  typeof time === "string" && typeof than === "string" && Date.parse(time) > Date.parse(than);
// A visit recorded since in another window is newer than a folded one, as in markThreadVisited. A
// folded move back in time marks the thread unread, which holds over any visit.
const keepLaterVisit = (current: unknown, value: unknown, before: unknown) =>
  isLater(current, value) && !isLater(before, value) ? current : value;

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
  const result = persistUiStateChanges(changes, lastStoredUiState);
  if (result === null) {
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
  // What another window stored since, in case this window missed its storage event.
  const previous = lastStoredUiState;
  lastStoredUiState = result.saved;
  showUiState(
    result.saved,
    SHARED_UI_STATE_KEYS.filter((key) => !Equal.equals(result.before[key], previous[key])),
  );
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
  if (!advancesVisit(state.threadLastVisitedAtById[threadId], visitedAt)) {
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

type ProjectOrderGroup = {
  readonly memberProjects: ReadonlyArray<{
    readonly physicalProjectKey: string;
    readonly workspaceRoot: string;
  }>;
};

/** The shown groups with the saved ones in the order saved last; unsaved ones keep their place. */
function groupsInSavedOrder(state: UiState, groups: readonly ProjectOrderGroup[]) {
  const positions = new Map(state.projectOrder.map((key, index) => [key, index]));
  const positionOf = (group: ProjectOrderGroup) =>
    Math.min(
      ...group.memberProjects.map(
        (member) =>
          positions.get(member.physicalProjectKey) ??
          positions.get(legacyProjectCwdPreferenceKey(member.workspaceRoot)) ??
          Infinity,
      ),
    );
  const isSaved = (group: ProjectOrderGroup) => positionOf(group) !== Infinity;
  const saved = groups.filter(isSaved).toSorted((a, b) => positionOf(a) - positionOf(b));
  let index = 0;
  return groups.map((group) => (isSaved(group) ? saved[index++]! : group));
}

/**
 * Places the dragged groups before or after the target, as the drag on the shown `groups` did,
 * within the order saved last. A move another window saved first then stays, and the same drag
 * saved twice gives the same order.
 */
export function reorderProjects(
  state: UiState,
  groups: readonly ProjectOrderGroup[],
  from: number | readonly number[],
  to: number,
): UiState {
  const indices = new Set(typeof from === "number" ? [from] : from);
  const dragged = groups.filter((_, index) => indices.has(index));
  const target = groups[to];
  if (dragged.length === 0 || indices.has(to) || !target) return state;
  const placeAfter = groups.some((_, index) => index < to && indices.has(index));
  const rest = groupsInSavedOrder(state, groups).filter((group) => !dragged.includes(group));
  const members = rest
    .toSpliced(rest.indexOf(target) + (placeAfter ? 1 : 0), 0, ...dragged)
    .flatMap((group) => group.memberProjects);
  const ordered = members.map((member) => member.physicalProjectKey);
  // Upgrade only paths we can resolve. Offline projects keep their saved slots.
  const byPath = new Map(
    members.map((member) => [
      legacyProjectCwdPreferenceKey(member.workspaceRoot),
      member.physicalProjectKey,
    ]),
  );
  const saved = new Set(state.projectOrder.map((key) => byPath.get(key) ?? key));
  const loaded = new Set(ordered);
  let index = 0;
  const projectOrder = Array.from(saved, (key) => (loaded.has(key) ? ordered[index++]! : key));
  return { ...state, projectOrder: projectOrder.concat(ordered.slice(index)) };
}

interface UiStateStore extends UiState {
  markThreadVisited: (threadId: string, visitedAt: string) => void;
  markThreadUnread: (threadId: string, latestTurnCompletedAt: string | null | undefined) => void;
  setDefaultAdvertisedEndpointKey: (key: string | null) => void;
  setSidebarProjectScopeKeys: (projectKeys: readonly string[]) => void;
  setPullRequestMergeMethod: (method: PullRequestMergeMethod) => void;
  setProjectExpanded: (projectIds: string | readonly string[], expanded: boolean) => void;
  reorderProjects: (
    groups: readonly ProjectOrderGroup[],
    from: number | readonly number[],
    to: number,
  ) => void;
}

export const useUiStateStore = create<UiStateStore>((set) => {
  const change = (update: UiStateChange) => {
    pendingUiStateChanges.push(update);
    set((state) => update(state));
    debouncedSaveUiState.maybeExecute();
  };
  return {
    ...withTabProjectScope(lastStoredUiState),
    markThreadVisited: (threadId, visitedAt) =>
      change((state) => markThreadVisited(state, threadId, visitedAt)),
    markThreadUnread: (threadId, latestTurnCompletedAt) =>
      change((state) => markThreadUnread(state, threadId, latestTurnCompletedAt)),
    setDefaultAdvertisedEndpointKey: (key) =>
      change((state) => setDefaultAdvertisedEndpointKey(state, key)),
    setSidebarProjectScopeKeys: (projectKeys) =>
      change((state) => setSidebarProjectScopeKeys(state, projectKeys)),
    setPullRequestMergeMethod: (method) =>
      change((state) => setPullRequestMergeMethod(state, method)),
    setProjectExpanded: (projectIds, expanded) =>
      change((state) => setProjectExpanded(state, projectIds, expanded)),
    reorderProjects: (groups, from, to) =>
      change((state) => reorderProjects(state, groups, from, to)),
  };
});

useUiStateStore.subscribe((state, previous) => {
  if (state.sidebarProjectScopeKeys !== previous.sidebarProjectScopeKeys) {
    writeTabProjectScope(state.sidebarProjectScopeKeys);
  }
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
    // Clearing all storage reports no key.
    if (event.key !== PERSISTED_STATE_KEY && event.key !== null) return;
    const stored = readStoredUiState();
    if (stored === null) return;
    lastStoredUiState = stored;
    showUiState(pendingUiStateChanges.reduce((state, change) => change(state), stored));
  });
}
