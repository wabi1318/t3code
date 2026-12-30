import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentPresentations, environmentSummaries } from "./presentation";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { serverEnvironment } from "./server";

/**
 * Environments that keep a task list, this device's own first. One whose connection dropped stays,
 * with the tasks it last sent, so a reconnect does not empty the page.
 */
const userTaskEnvironmentIdsAtom = Atom.make((get) => {
  const primary = get(primaryEnvironmentIdAtom);
  const supported = get(environmentSummaries.environmentIdsAtom).filter(
    (id) =>
      get(environmentPresentations.presentationAtom(id))?.serverConfig?.environment.capabilities
        .userTasks === true,
  );
  const next = [
    ...supported.filter((id) => id === primary),
    ...supported.filter((id) => id !== primary),
  ];
  const previous = Option.getOrNull(get.self<ReadonlyArray<EnvironmentId>>());
  return previous !== null &&
    previous.length === next.length &&
    next.every((id, index) => id === previous[index])
    ? previous
    : next;
}).pipe(Atom.withLabel("web-user-task-environment-ids"));

export const userTaskListsAtom = Atom.make((get) =>
  get(userTaskEnvironmentIdsAtom).map((environmentId) => ({
    environmentId,
    result: get(serverEnvironment.userTasksLive({ environmentId, input: {} })),
  })),
).pipe(Atom.withLabel("web-user-task-lists"));

/** Tasks to do or in progress; null while no environment keeps a task list. */
export const openUserTaskCountAtom = Atom.make((get) => {
  const lists = get(userTaskListsAtom);
  if (lists.length === 0) return null;
  return lists
    .flatMap(({ result }) => AsyncResult.getOrElse(result, () => null)?.tasks ?? [])
    .filter((task) => task.status === "todo" || task.status === "in_progress").length;
}).pipe(Atom.withLabel("web-open-user-task-count"));
