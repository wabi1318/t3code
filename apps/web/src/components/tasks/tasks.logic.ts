import type { UserTask, UserTaskId } from "@t3tools/contracts/userTask";

// The server's limits.
export const TASK_TITLE_MAX_LENGTH = 500;
export const TASK_NOTE_MAX_LENGTH = 20_000;

export function matchesTaskQuery(task: Pick<UserTask, "title" | "note">, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return `${task.title}\n${task.note}`.toLocaleLowerCase().includes(needle);
}

/**
 * The task a dropped one lands before, or null for the end. Tasks hidden by a filter keep their
 * place: dropped last among the shown ones, it goes right after the one now above it.
 */
export function dropTarget(
  allIds: ReadonlyArray<UserTaskId>,
  shownIds: ReadonlyArray<UserTaskId>,
  movedId: UserTaskId,
  to: number,
): UserTaskId | null {
  const shown = shownIds.filter((id) => id !== movedId);
  const below = shown[to];
  if (below !== undefined) return below;
  const rest = allIds.filter((id) => id !== movedId);
  const above = shown.at(-1);
  return above === undefined ? null : (rest[rest.indexOf(above) + 1] ?? null);
}
