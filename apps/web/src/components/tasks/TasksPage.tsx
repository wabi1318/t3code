import { useAtomValue } from "@effect/atom-react";
import { isServerConfigPending } from "@t3tools/client-runtime/state/shared-settings";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  UserTaskChangeInput,
  UserTaskChangeResult,
  UserTaskId,
  UserTaskStatus,
} from "@t3tools/contracts/userTask";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon, SearchIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { useEnvironmentLabel, useEnvironments } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { userTaskListsAtom } from "../../state/userTasks";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SidebarInset } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import { TASK_STATUS_PRESENTATION, TASK_STATUSES } from "./taskPresentation";
import { matchesTaskQuery, TASK_TITLE_MAX_LENGTH } from "./tasks.logic";
import { UserTaskSection } from "./UserTaskSection";

export function TasksPage() {
  const gt = useGT();
  const messages = useMessages();
  const lists = useAtomValue(userTaskListsAtom).map(({ environmentId, result }) => ({
    environmentId,
    tasks: AsyncResult.getOrElse(result, () => null)?.tasks ?? null,
    error: result._tag === "Failure" ? formatEnvironmentQueryError(result.cause, messages) : null,
  }));
  const [filter, setFilter] = useState<UserTaskStatus | null>(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<{
    readonly environmentId: EnvironmentId;
    readonly taskId: UserTaskId;
  } | null>(null);
  const change = useAtomCommand(serverEnvironment.changeUserTasks, "Change tasks");
  const home = lists[0]?.environmentId ?? null;
  const canAdd = useAtomValue(serverEnvironment.changeUserTasks.permissionAtom(home));

  const save = async (
    environmentId: EnvironmentId,
    input: UserTaskChangeInput,
  ): Promise<UserTaskChangeResult | null> => {
    const result = await change({ environmentId, input });
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not save tasks`,
          description: errorDisplayMessage(squashAtomCommandFailure(result), messages) ?? undefined,
        }),
      );
    }
    return null;
  };

  const add = async (title: string) => {
    if (home === null) return false;
    const saved = await save(home, { add: [{ title }] });
    if (saved === null) return false;
    // A new task must not vanish behind the current filter.
    setFilter((current) => (current === "todo" ? current : null));
    setQuery("");
    return true;
  };

  const tasks = lists.flatMap((list) => list.tasks ?? []);
  const sections = lists.map((list) => ({
    ...list,
    shown: (list.tasks ?? []).filter(
      (task) => (filter === null || task.status === filter) && matchesTaskQuery(task, query),
    ),
  }));
  const loading = lists.some((list) => list.tasks === null && list.error === null);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader
          electron={isElectron}
          reserveNativeControls
          className="border-b border-border"
        >
          <h1 className="text-sm font-medium">
            <T context="page with the user's own to-do list">Tasks</T>
          </h1>
          <div className="ml-auto flex min-w-0 flex-1 items-center justify-end">
            <InputGroup className="min-w-0 flex-1 sm:w-56 sm:flex-none">
              <InputGroupAddon>
                <SearchIcon aria-hidden />
              </InputGroupAddon>
              {/* Native search inputs clear on Escape even during IME composition. */}
              <InputGroupInput
                type="text"
                role="searchbox"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  const composing = event.nativeEvent.isComposing || event.keyCode === 229;
                  if (event.key === "Escape" && !composing) setQuery("");
                }}
                placeholder={gt({ context: "search field placeholder" })`Search`}
                aria-label={gt`Search tasks`}
              />
            </InputGroup>
          </div>
        </WorkspacePageHeader>
        {home === null ? (
          <NoTaskEnvironment />
        ) : (
          <>
            <div
              role="group"
              aria-label={gt`Filter by status`}
              className="flex shrink-0 flex-wrap gap-1.5 border-b border-border px-3 py-2"
            >
              <Toggle
                variant="outline"
                size="sm"
                pressed={filter === null}
                onPressedChange={() => setFilter(null)}
              >
                {gt({ context: "task filter" })`All`}
                <span className="text-muted-foreground tabular-nums">{tasks.length}</span>
              </Toggle>
              {TASK_STATUSES.map((status) => (
                <Toggle
                  key={status}
                  variant="outline"
                  size="sm"
                  pressed={filter === status}
                  onPressedChange={(pressed) => setFilter(pressed ? status : null)}
                >
                  {messages(TASK_STATUS_PRESENTATION[status].label)}
                  <span className="text-muted-foreground tabular-nums">
                    {tasks.filter((task) => task.status === status).length}
                  </span>
                </Toggle>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-2.5 pb-3">
              <div className="flex max-w-4xl flex-col gap-1.5">
                <AddTaskInput
                  environmentId={home}
                  named={lists.length > 1}
                  disabled={!canAdd}
                  onAdd={add}
                />
                {sections.map((section) =>
                  section.error !== null ? (
                    <p key={section.environmentId} role="alert" className="px-2.5 py-2 text-sm">
                      {gt`Could not load tasks: ${{ error: section.error }}`}
                    </p>
                  ) : section.tasks !== null && section.shown.length > 0 ? (
                    <UserTaskSection
                      key={section.environmentId}
                      environmentId={section.environmentId}
                      named={lists.length > 1}
                      tasks={section.tasks}
                      shown={section.shown}
                      doneOnly={filter === "done"}
                      expandedId={
                        expanded?.environmentId === section.environmentId ? expanded.taskId : null
                      }
                      onExpandedIdChange={(taskId) =>
                        setExpanded(
                          taskId === null ? null : { environmentId: section.environmentId, taskId },
                        )
                      }
                      onChange={(input) => save(section.environmentId, input)}
                    />
                  ) : null,
                )}
                {!loading &&
                sections.every(
                  (section) => section.error === null && section.shown.length === 0,
                ) ? (
                  <p className="py-7 text-center text-sm text-muted-foreground">
                    <T>No tasks</T>
                  </p>
                ) : null}
              </div>
            </div>
          </>
        )}
      </div>
    </SidebarInset>
  );
}

function NoTaskEnvironment() {
  const { isReady, environments } = useEnvironments();
  if (!isReady || environments.some(isServerConfigPending)) return null;
  return (
    <p className="px-3 py-10 text-center text-sm text-balance text-muted-foreground">
      <T>Tasks are kept by the T3 Code server. Connect to one, or update it if it is older.</T>
    </p>
  );
}

function AddTaskInput(props: {
  readonly environmentId: EnvironmentId;
  readonly named: boolean;
  readonly disabled: boolean;
  /** Resolves true once the task is saved. */
  readonly onAdd: (title: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const label = useEnvironmentLabel(props.environmentId);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const add = async () => {
    const title = text.trim();
    if (title === "" || saving) return;
    setSaving(true);
    const added = await props.onAdd(title);
    setSaving(false);
    if (added) setText("");
  };
  return (
    <InputGroup>
      <InputGroupAddon>
        <PlusIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        value={text}
        maxLength={TASK_TITLE_MAX_LENGTH}
        disabled={props.disabled}
        // Read-only, not disabled, so the box keeps focus for the next task.
        readOnly={saving}
        aria-busy={saving}
        placeholder={gt`Add a task and press Enter`}
        aria-label={gt`Add a task`}
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          // Some browsers report the Enter that confirms an IME candidate as key code 229.
          const composing = event.nativeEvent.isComposing || event.keyCode === 229;
          if (event.key !== "Enter" || composing) return;
          event.preventDefault();
          void add();
        }}
      />
      {props.named && label !== null ? (
        <InputGroupAddon align="inline-end" className="min-w-0 max-w-44">
          <span dir="auto" className="min-w-0 truncate text-xs text-muted-foreground">
            {label}
          </span>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}
