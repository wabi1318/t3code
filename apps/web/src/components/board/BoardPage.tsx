import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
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
import { createInboxReturnTracker } from "@t3tools/client-runtime/state/thread-inbox";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  AlarmClockIcon,
  CircleAlertIcon,
  EyeIcon,
  MessageSquareIcon,
  PlusIcon,
  SearchIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { m } from "~/i18n/messages";
import { isElectron } from "../../env";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useThreadActions } from "../../hooks/useThreadActions";
import {
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../../state/entities";
import { environmentSummaries } from "../../state/presentation";
import { useEnvironmentsWithScope } from "../../state/session";
import { filterSidebarV2VisibleThreads, useSnoozeWakeClock } from "../Sidebar.logic";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import type { SnoozePreset } from "../Sidebar.snooze";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SidebarInset } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import { BoardChatPane, BoardNewChatPane } from "./BoardChatPane";
import { BoardThreadCard } from "./BoardThreadCard";
import {
  BOARD_COLUMNS,
  matchesBoardQuery,
  partitionBoardThreads,
  type BoardColumn,
} from "./board.logic";
import { useStartBoardChat } from "./useStartBoardChat";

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
  { readonly title: string; readonly icon: LucideIcon; readonly empty: string }
> = {
  snoozed: {
    title: msg("Snoozed", { $context: "board column of threads hidden until later" }),
    icon: AlarmClockIcon,
    empty: msg("No snoozed threads"),
  },
  working: {
    title: msg("Working", { $context: "board column of threads an agent is running" }),
    icon: ActivityIcon,
    empty: msg("Nothing running"),
  },
  "needs-action": {
    title: msg("Needs action"),
    icon: CircleAlertIcon,
    empty: msg("Nothing blocked or paused"),
  },
  review: {
    title: msg("Review", { $context: "board column of finished threads to check" }),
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

function partitionBoard(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, unknown>;
  // Snooze wakes and the working grace depend on the clock, so a new key repartitions.
  readonly clockKey: string;
}) {
  const observation = boardInbox.observe(input.threads);
  const now = new Date().toISOString();
  const columns = partitionBoardThreads(
    filterSidebarV2VisibleThreads(input.threads, null, input.delegatedUnderParent),
    {
      now,
      configLoaded: (thread) => input.serverConfigs.has(thread.environmentId),
      isWorking: observation.isWorking,
      returnedAt: observation.returnedAt,
    },
  );
  return { columns, now };
}

function toastActionFailure(title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : m(msg("An error occurred.")),
    }),
  );
}

export function BoardPage() {
  const search: BoardSearch = useSearch({ from: "/_chat/board" });
  const navigate = useNavigate();
  const router = useRouter();
  const gt = useGT();
  const messages = useMessages();
  const threads = useQuietThreadShells();
  const projects = useProjects();
  const groups = useSidebarProjectGroups();
  const delegatedUnderParent = useDelegatedUnderParent();
  const serverConfigs = useServerConfigs();
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const nowMinute = useNowMinute();
  const snoozeWakeClock = useSnoozeWakeClock(threads);
  const inboxVersion = useSyncExternalStore(boardInbox.subscribe, boardInbox.getSnapshot);
  const { settleThread, snoozeThread, unsnoozeThread } = useThreadActions();
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  const startBoardChat = useStartBoardChat();
  const connectedEnvironmentIds = useAtomValue(environmentSummaries.connectedEnvironmentIdsAtom);
  const [startingChat, setStartingChat] = useState(false);
  const pagingKey = `${search.project ?? ""}\n${search.q ?? ""}`;
  const [paging, setPaging] = useState<{
    readonly key: string;
    readonly shown: Partial<Record<BoardColumn, number>>;
  }>({ key: pagingKey, shown: {} });
  // A different filter starts every column from its first page again.
  const shownByColumn = paging.key === pagingKey ? paging.shown : {};

  const { columns, now } = partitionBoard({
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
  const groupLabelByKey = new Map(groups.map((group) => [group.projectKey, group.displayName]));
  const selectedGroup = groups.find((group) => group.projectKey === search.project) ?? null;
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
    (selectedGroup === null ||
      groupKeyByProjectKey.get(projectKeyOf(thread.environmentId, thread.projectId)) ===
        selectedGroup.projectKey) &&
    matchesBoardQuery(thread, query);

  const chatRef =
    search.chatEnvironmentId !== undefined && search.chatThreadId !== undefined
      ? scopeThreadRef(search.chatEnvironmentId, search.chatThreadId)
      : null;
  const chatKey = chatRef === null ? null : scopedThreadKey(chatRef);

  const updateSearch = (patch: Partial<BoardSearch>) =>
    void navigate({
      to: "/board",
      search: (previous: BoardSearch) => ({ ...previous, ...patch }),
      replace: true,
    });
  const openChat = (ref: ScopedThreadRef) =>
    updateSearch({
      chatEnvironmentId: ref.environmentId,
      chatThreadId: ref.threadId,
      newChat: undefined,
    });
  const closeChat = () =>
    updateSearch({ chatEnvironmentId: undefined, chatThreadId: undefined, newChat: undefined });
  const openNewChat = () =>
    updateSearch({ chatEnvironmentId: undefined, chatThreadId: undefined, newChat: true });

  // Archived members take no new threads; among the rest, prefer one this client can reach and
  // start threads in.
  const defaultProject =
    defaultProjectRef === null
      ? null
      : (projectByKey.get(
          projectKeyOf(defaultProjectRef.environmentId, defaultProjectRef.projectId),
        ) ?? null);
  const candidateProjects: readonly EnvironmentProject[] =
    selectedGroup !== null
      ? selectedGroup.memberProjects.filter(isPickableProjectMember)
      : defaultProject === null
        ? []
        : [defaultProject];
  const operableEnvironmentIds = useEnvironmentsWithScope(
    candidateProjects,
    AuthOrchestrationOperateScope,
  );
  const canStartIn = (project: EnvironmentProject) =>
    operableEnvironmentIds.has(project.environmentId);
  const targetProject: EnvironmentProject | null =
    candidateProjects.find(
      (project) => canStartIn(project) && connectedEnvironmentIds.includes(project.environmentId),
    ) ??
    candidateProjects.find(canStartIn) ??
    candidateProjects[0] ??
    null;
  const canStartThreads = targetProject !== null && canStartIn(targetProject);
  const targetProjectLabel =
    targetProject === null
      ? null
      : (groupLabelByKey.get(
          groupKeyByProjectKey.get(projectKeyOf(targetProject.environmentId, targetProject.id)) ??
            "",
        ) ?? targetProject.title);
  const sendNewChat = async (text: string): Promise<boolean> => {
    if (targetProject === null || !canStartThreads || text.trim() === "") return false;
    setStartingChat(true);
    const ref = await startBoardChat(targetProject, text.trim()).finally(() =>
      setStartingChat(false),
    );
    if (ref === null) return false;
    // Someone who moved on keeps their view; the new chat waits on the board.
    const { location } = router.state;
    if (location.pathname === "/board" && (location.search as BoardSearch).newChat === true) {
      openChat(ref);
    }
    return true;
  };

  const settle = (ref: ScopedThreadRef) =>
    void settleThread(ref).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastActionFailure(m(msg("Failed to settle thread")), squashAtomCommandFailure(result));
      }
    });
  const snooze = (ref: ScopedThreadRef, preset: Pick<SnoozePreset, "snoozedUntil">) =>
    void snoozeThread(ref, preset.snoozedUntil).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastActionFailure(m(msg("Failed to snooze thread")), squashAtomCommandFailure(result));
      }
    });
  const wake = (ref: ScopedThreadRef) =>
    void unsnoozeThread(ref).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastActionFailure(m(msg("Failed to wake thread")), squashAtomCommandFailure(result));
      }
    });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={chatRef === null && search.newChat !== true}
            className="border-b border-border"
          >
            <h1 className="text-sm font-medium">
              <T>Board</T>
            </h1>
            <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2">
              <InputGroup className="min-w-0 flex-1 sm:w-56 sm:flex-none">
                <InputGroupAddon>
                  <SearchIcon aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  value={query}
                  onChange={(event) => updateSearch({ q: event.currentTarget.value || undefined })}
                  placeholder={gt("Filter board…")}
                  aria-label={gt("Filter board")}
                />
              </InputGroup>
              <Button variant="outline" size="sm" onClick={openNewChat}>
                <MessageSquareIcon />
                <span className="max-sm:sr-only">
                  <T>Board chat</T>
                </span>
              </Button>
              <Button
                size="sm"
                disabled={targetProject === null || !canStartThreads}
                onClick={() => {
                  if (targetProject === null) return;
                  void handleNewThread(
                    scopeProjectRef(targetProject.environmentId, targetProject.id),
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

          {chipGroups.length > 1 || selectedGroup !== null ? (
            <div
              role="group"
              aria-label={gt("Filter by project")}
              className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-border px-3 py-2"
            >
              <Toggle
                variant="outline"
                size="sm"
                pressed={selectedGroup === null}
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
                                : groupLabelByKey.get(groupKey)) ??
                              project?.title ??
                              gt("Unknown project")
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
                            now={now}
                            timestampFormat={timestampFormat}
                            onOpen={openChat}
                            onSettle={settle}
                            onSnooze={snooze}
                            onWake={wake}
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
                        {gt("Show {count} more", {
                          count: Math.min(COLUMN_PAGE_SIZE, shown.length - limit),
                        })}
                      </Button>
                    ) : null}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
        {chatRef !== null ? (
          <BoardChatPane key={chatKey} threadRef={chatRef} onClose={closeChat} />
        ) : search.newChat === true ? (
          <BoardNewChatPane
            projectLabel={targetProjectLabel}
            canStart={canStartThreads}
            sending={startingChat}
            onSend={sendNewChat}
            onClose={closeChat}
          />
        ) : null}
      </div>
    </SidebarInset>
  );
}
