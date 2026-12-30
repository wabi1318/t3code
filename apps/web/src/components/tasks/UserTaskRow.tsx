import type { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UserTask, UserTaskPriority, UserTaskStatus } from "@t3tools/contracts/userTask";
import { T, useGT, useMessages } from "gt-react";
import { GripVerticalIcon, MessageSquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { requestConfirmDialog } from "../../confirmDialog";
import { useStableCallback } from "../../hooks/useStableCallback";
import { MarkdownThreadLink } from "../chat/MarkdownThreadLink";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  isTaskPriority,
  isTaskStatus,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_PRESENTATION,
  TASK_STATUSES,
} from "./taskPresentation";
import { TASK_NOTE_MAX_LENGTH, TASK_TITLE_MAX_LENGTH } from "./tasks.logic";

export interface UserTaskEdit {
  readonly title?: string;
  readonly note?: string;
  readonly status?: UserTaskStatus;
  readonly priority?: UserTaskPriority;
}

export function UserTaskRow(props: {
  readonly environmentId: EnvironmentId;
  readonly task: UserTask;
  readonly expanded: boolean;
  readonly canEdit: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  /** Resolves true once the change is saved. */
  readonly onEdit: (edit: UserTaskEdit) => Promise<boolean>;
  readonly onRemove: () => void;
  /** Absent for a done task, which has no order to change. */
  readonly sortable?: ReturnType<typeof useSortable>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { task, expanded, canEdit, sortable } = props;
  const [renaming, setRenaming] = useState(false);
  const renameButtonRef = useRef<HTMLButtonElement>(null);
  const status = TASK_STATUS_PRESENTATION[task.status];
  const StatusIcon = status.icon;
  const done = task.status === "done";
  const noteLine = task.note.split("\n").find((line) => line.trim() !== "");
  const threadLabel = task.thread?.label;

  const remove = async () => {
    const confirmed = await requestConfirmDialog(gt`Delete the task “${{ title: task.title }}”?`, {
      variant: "destructive",
    });
    if (confirmed === true) props.onRemove();
  };

  return (
    <li
      ref={sortable?.setNodeRef}
      style={{
        transform: CSS.Translate.toString(sortable?.transform ?? null),
        transition: sortable?.transition,
      }}
      className={cn(
        "group/task rounded-lg",
        expanded && "my-1 bg-card ring-1 ring-border ring-inset",
        sortable?.isDragging && "relative z-10 bg-background shadow-md",
      )}
    >
      <div
        className={cn(
          "flex items-start gap-2.5 rounded-lg px-2.5 py-2",
          !expanded && "hover:bg-accent/50",
        )}
      >
        <SharedTooltipTrigger
          label={done ? <T>Move back to do</T> : <T>Mark as done</T>}
          render={
            <button
              type="button"
              aria-label={
                done
                  ? gt`Move ${{ title: task.title }} back to do`
                  : gt`Mark ${{ title: task.title }} as done`
              }
              disabled={!canEdit}
              onClick={() => void props.onEdit({ status: done ? "todo" : "done" })}
              className={cn(
                "relative mt-0.5 shrink-0 cursor-pointer rounded-full outline-none after:absolute after:-inset-1.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default pointer-coarse:after:-inset-3",
                status.className,
              )}
            >
              <StatusIcon className="size-4" aria-hidden />
            </button>
          }
        />
        {renaming ? (
          <Input
            autoFocus
            size="sm"
            defaultValue={task.title}
            maxLength={TASK_TITLE_MAX_LENGTH}
            aria-label={gt`Task title`}
            onFocus={(event) => event.currentTarget.select()}
            onBlur={(event) => {
              setRenaming(false);
              const title = event.currentTarget.value.trim();
              if (title !== "" && title !== task.title) void props.onEdit({ title });
            }}
            onKeyDown={(event) => {
              // Some browsers report the Enter that confirms an IME candidate as key code 229.
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape") event.currentTarget.value = task.title;
              else if (event.key !== "Enter") return;
              event.preventDefault();
              // Leaving the field saves it.
              renameButtonRef.current?.focus();
            }}
          />
        ) : (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => props.onExpandedChange(!expanded)}
            className="min-w-0 flex-1 cursor-pointer rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span
              dir={textDirection(task.title)}
              className={cn(
                "block text-sm leading-5 wrap-anywhere",
                done && "text-muted-foreground line-through",
              )}
            >
              {task.title}
            </span>
            <span className="sr-only">{messages(status.label)}</span>
            {!expanded && (noteLine !== undefined || threadLabel !== undefined) ? (
              <span className="flex flex-wrap gap-x-2.5 text-xs text-muted-foreground">
                {noteLine !== undefined ? (
                  <span dir="auto" className="min-w-0 truncate">
                    {noteLine}
                  </span>
                ) : null}
                {threadLabel !== undefined ? (
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <MessageSquareIcon className="size-3 shrink-0" aria-hidden />
                    <span dir="auto" className="truncate">
                      {threadLabel}
                    </span>
                  </span>
                ) : null}
              </span>
            ) : null}
          </button>
        )}
        {task.priority === "high" ? (
          <Badge variant="warning">
            <T>High priority</T>
          </Badge>
        ) : task.priority === "low" ? (
          <Badge variant="outline">
            <T>Low priority</T>
          </Badge>
        ) : null}
        {sortable !== undefined ? (
          <button
            type="button"
            ref={sortable.setActivatorNodeRef}
            {...sortable.attributes}
            {...sortable.listeners}
            aria-label={gt`Reorder ${{ title: task.title }}`}
            className="flex size-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 opacity-0 outline-none group-hover/task:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:cursor-grabbing pointer-coarse:opacity-100"
          >
            <GripVerticalIcon className="size-3.5" aria-hidden />
          </button>
        ) : null}
      </div>
      {expanded ? (
        <div className="flex flex-col gap-2.5 px-2.5 pb-3 sm:pl-9">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span aria-hidden className="min-w-14 text-xs text-muted-foreground">
              {gt({ context: "how far a task has come" })`Status`}
            </span>
            <ToggleGroup
              aria-label={gt({ context: "how far a task has come" })`Status`}
              value={[task.status]}
              disabled={!canEdit}
              onValueChange={([next]) => {
                if (isTaskStatus(next)) void props.onEdit({ status: next });
              }}
            >
              {TASK_STATUSES.map((value) => (
                <Toggle key={value} value={value}>
                  {messages(TASK_STATUS_PRESENTATION[value].label)}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span aria-hidden className="min-w-14 text-xs text-muted-foreground">
              {gt({ context: "how important a task is" })`Priority`}
            </span>
            <ToggleGroup
              aria-label={gt({ context: "how important a task is" })`Priority`}
              value={[task.priority]}
              disabled={!canEdit}
              onValueChange={([next]) => {
                if (isTaskPriority(next)) void props.onEdit({ priority: next });
              }}
            >
              {TASK_PRIORITIES.map((value) => (
                <Toggle key={value} value={value}>
                  {messages(TASK_PRIORITY_LABELS[value])}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
          <UserTaskNoteField
            note={task.note}
            canEdit={canEdit}
            onSave={(note) => props.onEdit({ note })}
          />
          <div className="flex flex-wrap items-center gap-2">
            {task.thread !== undefined ? (
              <span className="min-w-0 text-xs">
                <MarkdownThreadLink
                  environmentId={props.environmentId}
                  link={task.thread}
                  label={threadLabel ?? null}
                />
              </span>
            ) : null}
            <div className="ml-auto flex shrink-0 gap-1">
              <Button
                ref={renameButtonRef}
                variant="ghost-muted"
                size="xs"
                disabled={!canEdit}
                onClick={() => setRenaming(true)}
              >
                <T>Rename</T>
              </Button>
              <Button
                variant="ghost-destructive"
                size="xs"
                disabled={!canEdit}
                onClick={() => void remove()}
              >
                <T>Delete</T>
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** Saves when it loses focus or goes away. */
function UserTaskNoteField(props: {
  readonly note: string;
  readonly canEdit: boolean;
  readonly onSave: (note: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const { note } = props;
  const [draft, setDraft] = useState<{ readonly base: string; readonly text: string } | null>(null);
  const [focused, setFocused] = useState(false);
  // A blurred draft stays until the note it was written over changes, so a save in flight shows
  // the new text and a failed one keeps it.
  const text = draft !== null && (focused || draft.base === note) ? draft.text : note;
  const sentRef = useRef<string | null>(null);
  const save = useStableCallback(() => {
    if (text === note || text === sentRef.current) return;
    sentRef.current = text;
    void props.onSave(text).then((saved) => {
      if (!saved) sentRef.current = null;
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a field removed while it has focus never blurs, which would lose the text
  useEffect(() => save, [save]);

  return (
    <Textarea
      size="sm"
      value={text}
      maxLength={TASK_NOTE_MAX_LENGTH}
      readOnly={!props.canEdit}
      placeholder={gt({ context: "free text kept with a task" })`Note`}
      aria-label={gt({ context: "free text kept with a task" })`Note`}
      onFocus={() => {
        setFocused(true);
        setDraft({ base: note, text });
        sentRef.current = null;
      }}
      onChange={(event) => setDraft({ base: note, text: event.currentTarget.value })}
      onBlur={() => {
        setFocused(false);
        save();
      }}
    />
  );
}
