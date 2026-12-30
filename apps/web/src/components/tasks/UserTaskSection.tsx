import {
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  UserTask,
  UserTaskChangeInput,
  UserTaskChangeResult,
  UserTaskId,
} from "@t3tools/contracts/userTask";
import { useGT } from "gt-react";
import { useState, type ComponentProps } from "react";

import { useEnvironmentLabel } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { dropTarget } from "./tasks.logic";
import { UserTaskRow } from "./UserTaskRow";

/** One environment's tasks: open ones in the user's order, done ones below. */
export function UserTaskSection(props: {
  readonly environmentId: EnvironmentId;
  /** Whether to show whose tasks these are. */
  readonly named: boolean;
  readonly tasks: ReadonlyArray<UserTask>;
  /** The tasks that pass the page's filter and search. */
  readonly shown: ReadonlyArray<UserTask>;
  readonly doneOnly: boolean;
  readonly expandedId: UserTaskId | null;
  readonly onExpandedIdChange: (id: UserTaskId | null) => void;
  /** Resolves null when nothing was saved. */
  readonly onChange: (input: UserTaskChangeInput) => Promise<UserTaskChangeResult | null>;
}) {
  const gt = useGT();
  const { environmentId, tasks, shown, onChange } = props;
  const label = useEnvironmentLabel(environmentId);
  const canEdit = useAtomValue(serverEnvironment.changeUserTasks.permissionAtom(environmentId));
  const [doneExpanded, setDoneExpanded] = useState(true);
  // Held only until the server sends the next list, which has the new order.
  const [dropped, setDropped] = useState<{
    readonly over: ReadonlyArray<UserTask>;
    readonly order: ReadonlyArray<UserTaskId>;
  } | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const done = shown.filter((task) => task.status === "done");
  const unordered = shown.filter((task) => task.status !== "done");
  const order = dropped !== null && dropped.over === tasks ? dropped.order : null;
  const open =
    order === null
      ? unordered
      : unordered.toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const openIds = open.map((task) => task.id);

  const handleDragEnd = (event: DragEndEvent) => {
    const from = openIds.findIndex((id) => id === event.active.id);
    const to = openIds.findIndex((id) => id === event.over?.id);
    const id = openIds[from];
    if (id === undefined || to === -1 || from === to) return;
    const beforeId = dropTarget(
      tasks.map((task) => task.id),
      openIds,
      id,
      to,
    );
    setDropped({ over: tasks, order: arrayMove(openIds, from, to) });
    void onChange({ move: { id, beforeId } }).then((saved) => {
      if (saved === null) setDropped(null);
    });
  };

  const rowProps = (task: UserTask): ComponentProps<typeof UserTaskRow> => ({
    environmentId,
    task,
    canEdit,
    expanded: props.expandedId === task.id,
    onExpandedChange: (expanded) => props.onExpandedIdChange(expanded ? task.id : null),
    onEdit: async (edit) => {
      const saved = await onChange({ edit: [{ id: task.id, ...edit }] });
      if (saved === null) return false;
      // A renamed task has a new id; it stays open under it.
      const renamedTo = edit.title === undefined ? undefined : saved.changedIds[0];
      if (renamedTo !== undefined) props.onExpandedIdChange(renamedTo);
      return true;
    },
    onRemove: () => void onChange({ remove: [task.id] }),
  });

  return (
    <section aria-label={label ?? undefined}>
      {props.named && label !== null ? (
        <h2 dir="auto" className="truncate px-2.5 pt-2 pb-1 text-xs font-medium">
          {label}
        </h2>
      ) : null}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={openIds} strategy={verticalListSortingStrategy}>
          <ul>
            {open.map((task) => (
              <SortableUserTaskRow key={task.id} {...rowProps(task)} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      {done.length > 0 ? (
        <>
          <CollapsibleSectionHeader
            variant="panel"
            expanded={doneExpanded || props.doneOnly}
            onClick={() => setDoneExpanded(!doneExpanded)}
            accessory={<span className="font-normal tabular-nums">{done.length}</span>}
          >
            {gt({ context: "task status" })`Done`}
          </CollapsibleSectionHeader>
          {doneExpanded || props.doneOnly ? (
            <ul>
              {done.map((task) => (
                <UserTaskRow key={task.id} {...rowProps(task)} />
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function SortableUserTaskRow(props: ComponentProps<typeof UserTaskRow>) {
  const sortable = useSortable({ id: props.task.id, disabled: !props.canEdit });
  return <UserTaskRow {...props} sortable={sortable} />;
}
