import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isPickableProjectMember,
  pickableProjectGroups,
} from "@t3tools/client-runtime/state/project-grouping";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import {
  asLaunchingThread,
  createInboxReturnTracker,
} from "@t3tools/client-runtime/state/thread-inbox";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import {
  ActivityIcon,
  AlarmClockIcon,
  BookmarkIcon,
  CircleAlertIcon,
  EyeIcon,
  MessageSquareIcon,
  PlusIcon,
  SearchIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { useComposerDraftStore, usePromotingDraftThreadKeys } from "../../composerDraftStore";
import { isElectron } from "../../env";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useThreadActions } from "../../hooks/useThreadActions";
import {
  readThreadShell,
  useDelegatedUnderParent,
  useHiddenThreadKeys,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { environmentIdsKey } from "../../state/environmentAtomList";
import { environmentSummaries } from "../../state/presentation";
import { environmentSessionStatesAtom, sessionHasScope } from "../../state/session";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useSnoozeWakeClock } from "../Sidebar.logic";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import type { SnoozePreset } from "../Sidebar.snooze";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SidebarInset } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import { BoardChatPane, BoardNewChatPane } from "./BoardChatPane";
import { BoardNoteInput } from "./BoardNoteInput";
import { BoardThreadCard } from "./BoardThreadCard";
import {
  BOARD_COLUMNS,
  BOARD_QUERY_MAX_LENGTH,
  matchesBoardQuery,
  partitionBoardThreads,
  resolveBoardStartTarget,
  threadNotStarted,
  threadSupportsCompaction,
  type BoardColumn,
  type BoardStartProject,
  type BoardStartTarget,
} from "./board.logic";
import { boardChatDrafts, boardNoteDrafts } from "./boardDrafts";
import { useSaveBoardNote } from "./useSaveBoardNote";
import { useStartLaterNote } from "./useStartLaterNote";
import { useStartBoardChat, type BoardChatStart } from "./useStartBoardChat";

export interface BoardSearch {
  readonly project?: string | undefined;
  readonly q?: string | undefined;
  readonly chatEnvironmentId?: EnvironmentId | undefined;
  readonly chatThreadId?: ThreadId | undefined;
  /** The pane asks the first question of a new board chat. */
  readonly newChat?: true | undefined;
}

const COLUMN_PRESENTATION: Record<
  BoardColumn,
  { readonly title: string | Msg; readonly icon: LucideIcon; readonly empty: string }
> = {
  later: {
    title: msg({
      context: "board column of threads set aside until the user brings them back",
    })`Later`,
    icon: BookmarkIcon,
    empty: msg("Nothing set aside"),
  },
  snoozed: {
    title: msg({ context: "board column of threads hidden until later" })`Snoozed`,
    icon: AlarmClockIcon,
    empty: msg("No snoozed threads"),
  },
  working: {
    title: msg({ context: "board column of threads an agent is running" })`Working`,
    icon: ActivityIcon,
    empty: msg("Nothing running"),
  },
  "needs-action": {
    title: msg("Needs action"),
    icon: CircleAlertIcon,
    empty: msg("Nothing blocked or paused"),
  },
  review: {
    title: msg({ context: "board column of finished threads to check" })`Review`,
    icon: EyeIcon,
    empty: msg("Nothing to review"),
  },
};

// Idle threads can pile up in Review until they auto-settle; cards past this load on request.
const COLUMN_PAGE_SIZE = 50;

// Separate from the sidebar's: that one clears whenever its Working shelf is off.
const boardInbox = createInboxReturnTracker();

const projectKeyOf = (environmentId: EnvironmentId, projectId: string) =>
  `${environmentId}:${projectId}`;

type ProjectIdentity = Pick<EnvironmentProject, "environmentId" | "id">;
const isSameProject = (left: ProjectIdentity, right: ProjectIdentity) =>
  left.environmentId === right.environmentId && left.id === right.id;

function partitionBoard(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, unknown>;
  // Snooze wakes and the working grace depend on the clock, so a new key repartitions.
  readonly clockKey: string;
}) {
  const observation = boardInbox.observe(input.threads);
  const now = new Date().toISOString();
  return partitionBoardThreads(
    filterVisibleThreadListThreads(input.threads, {
      delegatedUnderParent: input.delegatedUnderParent,
    }),
    {
      now,
      configLoaded: (thread) => input.serverConfigs.has(thread.environmentId),
      isWorking: observation.isWorking,
      returnedAt: observation.returnedAt,
    },
  );
}

function toastActionFailure(title: string, error: unknown, m: MessageResolver) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : m(msg("An error occurred.")),
    }),
  );
}

/** The URL holds the filter, but it updates a moment after each key, so typing stays in a draft. */
function BoardFilterInput(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <InputGroup className="min-w-0 flex-1 sm:w-56 sm:flex-none">
      <InputGroupAddon>
        <SearchIcon aria-hidden />
      </InputGroupAddon>
      {/* Native search inputs clear on Escape even during IME composition. */}
      <InputGroupInput
        type="text"
        role="searchbox"
        maxLength={BOARD_QUERY_MAX_LENGTH}
        value={draft ?? props.value}
        onFocus={() => setDraft(props.value)}
        onBlur={() => setDraft(null)}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          props.onChange(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          const composing = event.nativeEvent.isComposing || event.keyCode === 229;
          if (event.key !== "Escape" || composing || event.currentTarget.value === "") return;
          setDraft("");
          props.onChange("");
        }}
        placeholder={gt`Filter board…`}
        aria-label={gt`Filter board`}
      />
    </InputGroup>
  );
}

export function BoardPage() {
  const search: BoardSearch = useSearch({ from: "/_chat/board" });
  const navigate = useNavigate();
  const gt = useGT();
  const messages = useMessages();
  const m = messages;
  const shells = useQuietThreadShells();
  // As in the sidebar: a thread this client is launching is under way, not finished work.
  const promotingDraftThreadKeys = usePromotingDraftThreadKeys();
  const threads =
    promotingDraftThreadKeys.length === 0
      ? shells
      : shells.map((thread) =>
          promotingDraftThreadKeys.includes(
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          )
            ? asLaunchingThread(thread)
            : thread,
        );
  const projects = useProjects();
  const groups = useSidebarProjectGroups();
  const delegatedUnderParent = useDelegatedUnderParent();
  const serverConfigs = useServerConfigs();
  const hiddenThreadKeys = useHiddenThreadKeys();
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const providersByEnvironment = useEnvironmentProviders();
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const nowMinute = useNowMinute();
  const snoozeWakeClock = useSnoozeWakeClock(threads);
  const inboxVersion = useSyncExternalStore(boardInbox.subscribe, boardInbox.getSnapshot);
  const { settleThread, snoozeThread, snoozeAfterCompaction, unsnoozeThread } = useThreadActions();
  const laterPendingRef = useRef<Set<string>>(new Set());
  const [laterPendingKeys, setLaterPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const markLaterPending = (key: string, pending: boolean) => {
    if (pending) laterPendingRef.current.add(key);
    else laterPendingRef.current.delete(key);
    setLaterPendingKeys(new Set(laterPendingRef.current));
  };
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  const startBoardChat = useStartBoardChat();
  const saveBoardNote = useSaveBoardNote();
  const startLaterNote = useStartLaterNote();
  const connectedEnvironmentIds = useAtomValue(environmentSummaries.connectedEnvironmentIdsAtom);
  const pagingKey = `${search.project ?? ""}\n${search.q ?? ""}`;
  const [paging, setPaging] = useState<{
    readonly key: string;
    readonly shown: Partial<Record<BoardColumn, number>>;
  }>({ key: pagingKey, shown: {} });
  // A different filter starts every column from its first page again, and for good: coming
  // back to an earlier filter must not render every card that was once expanded.
  if (paging.key !== pagingKey) setPaging({ key: pagingKey, shown: {} });
  const shownByColumn = paging.key === pagingKey ? paging.shown : {};

  // Steady through streaming, so a thread that moves does not re-render every other card.
  const cardNow = `${nowMinute}:00.000Z`;
  const columns = partitionBoard({
    threads,
    delegatedUnderParent,
    serverConfigs,
    clockKey: `${nowMinute}:${snoozeWakeClock}:${inboxVersion}`,
  });

  const projectByKey = new Map(
    projects.map((project) => [projectKeyOf(project.environmentId, project.id), project] as const),
  );
  const groupKeyByProjectKey = new Map(
    groups.flatMap((group) =>
      group.memberProjectRefs.map(
        (ref) => [projectKeyOf(ref.environmentId, ref.projectId), group.projectKey] as const,
      ),
    ),
  );
  const groupByKey = new Map(groups.map((group) => [group.projectKey, group] as const));
  const selectedGroup = groups.find((group) => group.projectKey === search.project) ?? null;
  // The URL can name a project this client does not have (yet): deleted, or still loading.
  const filtered = search.project !== undefined;
  const query = search.q ?? "";

  const threadCountByGroup = new Map<string, number>();
  let boardThreadCount = 0;
  for (const column of BOARD_COLUMNS) {
    for (const thread of columns[column]) {
      boardThreadCount++;
      const groupKey = groupKeyByProjectKey.get(
        projectKeyOf(thread.environmentId, thread.projectId),
      );
      if (groupKey !== undefined) {
        threadCountByGroup.set(groupKey, (threadCountByGroup.get(groupKey) ?? 0) + 1);
      }
    }
  }
  // Every open project stays pickable, so one with no cards can still start a chat or thread.
  const chipGroups = pickableProjectGroups(groups);
  const isShown = (thread: EnvironmentThreadShell) =>
    (!filtered ||
      (selectedGroup !== null &&
        groupKeyByProjectKey.get(projectKeyOf(thread.environmentId, thread.projectId)) ===
          selectedGroup.projectKey)) &&
    matchesBoardQuery(thread, query);

  const linkedChatRef =
    search.chatEnvironmentId !== undefined && search.chatThreadId !== undefined
      ? scopeThreadRef(search.chatEnvironmentId, search.chatThreadId)
      : null;
  // The cards leave out threads the tag filter hides; a saved link must not open one either.
  const chatRef =
    linkedChatRef !== null && !hiddenThreadKeys.has(threadKey(linkedChatRef))
      ? linkedChatRef
      : null;
  const chatKey = chatRef === null ? null : scopedThreadKey(chatRef);

  const updateSearch = (patch: Partial<BoardSearch>) =>
    void navigate({
      to: "/board",
      search: (previous: BoardSearch) => ({ ...previous, ...patch }),
      replace: true,
    });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tracker outlives the page: left running, it would date a run that ended meanwhile by the next visit, not by its end
  useEffect(() => () => void boardInbox.observe(null), []);
  // Below this width the pane lies over the board instead of beside it, so the board must not
  // take the keyboard, and what opened the pane gets the focus back when the pane closes.
  const paneCoversBoard = useMediaQuery("max-md") && (chatRef !== null || search.newChat === true);
  const paneOpenerRef = useRef<HTMLElement | null>(null);
  const returnFocusToOpener = () => {
    // A pane that gave way to another, as a box does to the chat it started, has not closed.
    if (document.querySelector("[data-side-chat-pane]") !== null) return;
    if (paneOpenerRef.current?.isConnected) paneOpenerRef.current.focus();
  };
  const showInPane = (
    pane: Pick<BoardSearch, "chatEnvironmentId" | "chatThreadId" | "newChat">,
  ) => {
    const opener = document.activeElement;
    if (
      (pane.newChat === true || pane.chatThreadId !== undefined) &&
      opener instanceof HTMLElement &&
      opener !== document.body &&
      opener.closest("[data-side-chat-pane]") === null
    ) {
      paneOpenerRef.current = opener;
    }
    updateSearch(pane);
  };
  const openChat = (ref: ScopedThreadRef) =>
    showInPane({
      chatEnvironmentId: ref.environmentId,
      chatThreadId: ref.threadId,
      newChat: undefined,
    });
  const openFullThread = (ref: ScopedThreadRef) =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  const startNote = (ref: ScopedThreadRef) => startLaterNote(ref, () => openFullThread(ref));
  const closeChat = () =>
    showInPane({ chatEnvironmentId: undefined, chatThreadId: undefined, newChat: undefined });
  const openNewChat = () => {
    // Already showing: the box, and a send under way in it, stay as they are.
    if (chatRef === null && search.newChat === true) return;
    showInPane({ chatEnvironmentId: undefined, chatThreadId: undefined, newChat: true });
  };

  // Archived members take no new threads; among the rest, prefer one this client can reach and
  // start threads in.
  const defaultProject =
    defaultProjectRef === null
      ? null
      : (projectByKey.get(
          projectKeyOf(defaultProjectRef.environmentId, defaultProjectRef.projectId),
        ) ?? null);
  // The project the sidebar stands a group on comes first, so a board chat starts where a
  // thread started from the sidebar would.
  const filteredProjects =
    selectedGroup === null
      ? null
      : selectedGroup.memberProjects
          .filter(isPickableProjectMember)
          .toSorted(
            (left, right) =>
              Number(isSameProject(right, selectedGroup)) -
              Number(isSameProject(left, selectedGroup)),
          );
  // With one project the chips are hidden, so its other machines have to be reachable unfiltered.
  const defaultGroup =
    defaultProject === null
      ? null
      : (groups.find(
          (group) =>
            group.projectKey ===
            groupKeyByProjectKey.get(projectKeyOf(defaultProject.environmentId, defaultProject.id)),
        ) ?? null);
  const defaultProjects: readonly EnvironmentProject[] =
    defaultProject === null
      ? []
      : [
          defaultProject,
          ...(defaultGroup?.memberProjects ?? []).filter(
            (member) => isPickableProjectMember(member) && !isSameProject(member, defaultProject),
          ),
        ];
  const candidateProjects: readonly EnvironmentProject[] =
    filteredProjects ?? (filtered ? [] : defaultProjects);
  const candidateEnvironmentIds = candidateProjects.map((project) => project.environmentId);
  const candidateSessions = useAtomValue(
    environmentSessionStatesAtom(environmentIdsKey(candidateEnvironmentIds)),
  );
  const sessionOf = (project: EnvironmentProject) =>
    candidateSessions[candidateEnvironmentIds.indexOf(project.environmentId)];
  const startTargetFor = (typedForKey: string | null) =>
    resolveBoardStartTarget({
      filtered,
      filteredProjects,
      defaultProjects,
      isTypedFor:
        typedForKey === null
          ? undefined
          : (project) => projectKeyOf(project.environmentId, project.id) === typedForKey,
      canStartIn: (project) => {
        const session = sessionOf(project);
        return session !== undefined && sessionHasScope(session, AuthOrchestrationOperateScope);
      },
      isRefused: (project) => {
        const session = sessionOf(project);
        return session !== undefined && sessionDeniesScope(session, AuthOrchestrationOperateScope);
      },
      isConnected: (project) => connectedEnvironmentIds.includes(project.environmentId),
    });
  const startTarget = startTargetFor(null);
  // One draft per project as the board groups them, whichever machine it would start on.
  const draftKey = filtered
    ? (search.project ?? null)
    : defaultProject === null
      ? null
      : (defaultGroup?.projectKey ?? projectKeyOf(defaultProject.environmentId, defaultProject.id));
  const chatTarget = startTargetFor(boardChatDrafts.useProjectKey(draftKey));
  const noteTarget = startTargetFor(boardNoteDrafts.useProjectKey(draftKey));
  // A new thread starts as a draft on this client, which needs no connection yet.
  const newThreadProject =
    startTarget._tag === "ready" || startTarget._tag === "offline" ? startTarget.project : null;
  // The same target under the name the board shows for its project. A project that lives on
  // several machines shares that name, so the machine the thread would start on is named too.
  const describeStartProject = (project: EnvironmentProject) => {
    const group = groupByKey.get(
      groupKeyByProjectKey.get(projectKeyOf(project.environmentId, project.id)) ?? "",
    );
    const name = group?.displayName ?? project.title;
    const machine = group?.memberProjects.find((member) =>
      isSameProject(member, project),
    )?.environmentLabel;
    const onSeveralMachines =
      new Set(group?.memberProjects.map((member) => member.environmentId)).size > 1;
    return onSeveralMachines && machine != null ? gt`${{ project: name }} on ${{ machine }}` : name;
  };
  const describeTarget = (
    target: BoardStartTarget<EnvironmentProject>,
  ): BoardStartTarget<BoardStartProject> =>
    "project" in target
      ? {
          _tag: target._tag,
          project: {
            key: projectKeyOf(target.project.environmentId, target.project.id),
            label: describeStartProject(target.project),
          },
        }
      : target;
  const sendNewChat = async (text: string): Promise<BoardChatStart | null> =>
    chatTarget._tag === "ready" && text.trim() !== ""
      ? startBoardChat(chatTarget.project, text.trim())
      : null;

  const saveNote = async (text: string): Promise<boolean> => {
    if (noteTarget._tag !== "ready" || text.trim() === "") return false;
    return (await saveBoardNote(noteTarget.project, text.trim())) !== null;
  };

  const settle = (ref: ScopedThreadRef) =>
    void settleThread(ref).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastActionFailure(m(msg("Failed to settle thread")), squashAtomCommandFailure(result), m);
      }
    });
  const snooze = (ref: ScopedThreadRef, preset: Pick<SnoozePreset, "snoozedUntil">) =>
    void snoozeThread(ref, preset.snoozedUntil).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastActionFailure(m(msg("Failed to snooze thread")), squashAtomCommandFailure(result), m);
      }
    });
  const setAsideForLater = (ref: ScopedThreadRef) => {
    const key = scopedThreadKey(ref);
    if (laterPendingRef.current.has(key)) return;
    const thread = readThreadShell(ref);
    const project =
      thread === null
        ? null
        : (projectByKey.get(projectKeyOf(thread.environmentId, thread.projectId)) ?? null);
    const compactFirst =
      thread !== null &&
      !threadNotStarted(thread) &&
      connectedEnvironmentIds.includes(ref.environmentId) &&
      threadSupportsCompaction({
        thread,
        project,
        providers: providersByEnvironment.get(ref.environmentId) ?? [],
      });
    if (!compactFirst) {
      snooze(ref, { snoozedUntil: INDEFINITE_SNOOZE_UNTIL });
      return;
    }
    markLaterPending(key, true);
    void snoozeAfterCompaction(ref, INDEFINITE_SNOOZE_UNTIL)
      .then((result) => {
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          toastActionFailure(
            m(msg("Failed to snooze thread")),
            squashAtomCommandFailure(result),
            m,
          );
        }
      })
      .finally(() => markLaterPending(key, false));
  };
  const wake = (ref: ScopedThreadRef) =>
    void unsnoozeThread(ref).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastActionFailure(m(msg("Failed to wake thread")), squashAtomCommandFailure(result), m);
      }
    });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" inert={paneCoversBoard}>
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={chatRef === null && search.newChat !== true}
            className="border-b border-border"
          >
            <h1 className="text-sm font-medium">
              <T>Board</T>
            </h1>
            <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2">
              <BoardFilterInput
                value={query}
                onChange={(value) => updateSearch({ q: value || undefined })}
              />
              <Button
                variant="outline"
                size="sm"
                data-opens-board-chat
                onClick={(event) => {
                  // Safari does not focus a clicked button, and the focus returns here later.
                  event.currentTarget.focus();
                  openNewChat();
                }}
              >
                <MessageSquareIcon />
                <span className="max-sm:sr-only">
                  <T>Board chat</T>
                </span>
              </Button>
              <Button
                size="sm"
                disabled={newThreadProject === null}
                onClick={() => {
                  if (newThreadProject === null) return;
                  void handleNewThread(
                    scopeProjectRef(newThreadProject.environmentId, newThreadProject.id),
                  );
                }}
              >
                <PlusIcon />
                <span className="max-sm:sr-only">
                  <T>New thread</T>
                </span>
              </Button>
            </div>
          </WorkspacePageHeader>

          {chipGroups.length > 1 || filtered ? (
            <div
              role="group"
              aria-label={gt`Filter by project`}
              className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-border px-3 py-2"
            >
              <Toggle
                variant="outline"
                size="sm"
                pressed={!filtered}
                onPressedChange={() => updateSearch({ project: undefined })}
              >
                <T>All projects</T>
                <span className="text-muted-foreground tabular-nums">{boardThreadCount}</span>
              </Toggle>
              {chipGroups.map((group) => (
                <Toggle
                  key={group.projectKey}
                  variant="outline"
                  size="sm"
                  pressed={group === selectedGroup}
                  onPressedChange={(pressed) =>
                    updateSearch({ project: pressed ? group.projectKey : undefined })
                  }
                >
                  {group.displayName}
                  <span className="text-muted-foreground tabular-nums">
                    {threadCountByGroup.get(group.projectKey) ?? 0}
                  </span>
                </Toggle>
              ))}
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-3">
            {BOARD_COLUMNS.map((column) => {
              const presentation = COLUMN_PRESENTATION[column];
              const Icon = presentation.icon;
              const shown = columns[column].filter(isShown);
              const limit = shownByColumn[column] ?? COLUMN_PAGE_SIZE;
              const headingId = `board-column-${column}`;
              return (
                <section
                  key={column}
                  aria-labelledby={headingId}
                  className="flex min-h-0 min-w-56 flex-1 basis-0 flex-col rounded-xl bg-muted/40"
                >
                  <div className="flex shrink-0 items-center gap-2 px-3 py-2">
                    <Icon className="size-4 text-muted-foreground" aria-hidden />
                    <h2 id={headingId} className="text-sm font-medium">
                      {messages(presentation.title)}
                    </h2>
                    <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                      {shown.length}
                    </span>
                  </div>
                  {column === "later" ? (
                    <BoardNoteInput
                      target={describeTarget(noteTarget)}
                      draftKey={draftKey}
                      onSave={saveNote}
                    />
                  ) : null}
                  <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
                    {shown.length === 0 ? (
                      <p className="px-1 py-6 text-center text-xs text-muted-foreground">
                        {messages(presentation.empty)}
                      </p>
                    ) : (
                      shown.slice(0, limit).map((thread) => {
                        const ref = scopeThreadRef(thread.environmentId, thread.id);
                        const projectKey = projectKeyOf(thread.environmentId, thread.projectId);
                        const groupKey = groupKeyByProjectKey.get(projectKey);
                        const project = projectByKey.get(projectKey) ?? null;
                        return (
                          <BoardThreadCard
                            key={scopedThreadKey(ref)}
                            thread={thread}
                            column={column}
                            projectLabel={
                              (groupKey === undefined
                                ? undefined
                                : groupByKey.get(groupKey)?.displayName) ??
                              project?.title ??
                              gt`Unknown project`
                            }
                            project={project}
                            providerEntry={
                              providerEntriesByEnvironment
                                .get(thread.environmentId)
                                ?.get(
                                  thread.runtime?.providerInstanceId ??
                                    thread.modelSelection.instanceId,
                                ) ?? null
                            }
                            selected={scopedThreadKey(ref) === chatKey}
                            configLoaded={serverConfigs.has(thread.environmentId)}
                            now={cardNow}
                            timestampFormat={timestampFormat}
                            onOpen={openChat}
                            onOpenFull={openFullThread}
                            onSettle={settle}
                            onSnooze={snooze}
                            onLater={setAsideForLater}
                            laterPending={laterPendingKeys.has(scopedThreadKey(ref))}
                            onWake={wake}
                            onStart={startNote}
                          />
                        );
                      })
                    )}
                    {shown.length > limit ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setPaging({
                            key: pagingKey,
                            shown: { ...shownByColumn, [column]: limit + COLUMN_PAGE_SIZE },
                          })
                        }
                      >
                        {gt`Show ${{ count: Math.min(COLUMN_PAGE_SIZE, shown.length - limit) }} more`}
                      </Button>
                    ) : null}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
        {chatRef !== null ? (
          <BoardChatPane
            key={chatKey}
            threadRef={chatRef}
            onClose={closeChat}
            onClosed={returnFocusToOpener}
          />
        ) : search.newChat === true ? (
          <BoardNewChatPane
            // Another project's box is another pane, so a send never opens its chat over it.
            key={draftKey}
            target={describeTarget(chatTarget)}
            draftKey={draftKey}
            onSend={sendNewChat}
            onStarted={openChat}
            onUnsent={openFullThread}
            onNeedsWorktree={async (text) => {
              if (!("project" in chatTarget)) return false;
              const { environmentId, id } = chatTarget.project;
              const settings = serverConfigs.get(environmentId)?.settings;
              const opened = await handleNewThread(scopeProjectRef(environmentId, id), {
                prompt: text,
                // Said outright: an empty draft it reuses keeps its own choices, and a new one
                // could decide otherwise from unsaved settings.
                envMode: "worktree",
                branch: null,
                worktreePath: null,
                startFromOrigin:
                  settings !== undefined &&
                  resolveProjectSettings(settings, id, chatTarget.project).settings
                    .newWorktreesStartFromOrigin,
              });
              if (opened === null) return false;
              const drafts = useComposerDraftStore.getState();
              // The machine the text was written for, which load balancing would otherwise pick.
              drafts.setDraftThreadContext(opened.draftId, {
                projectRef: scopeProjectRef(environmentId, id),
                environmentSelection: "manual",
                loadBalancedEnvironmentId: null,
              });
              // A reused draft that gained text of its own meanwhile keeps it, and so does the box.
              return drafts.getComposerDraft(opened.draftId)?.prompt === text;
            }}
            onClose={closeChat}
            onClosed={returnFocusToOpener}
          />
        ) : null}
      </div>
    </SidebarInset>
  );
}
