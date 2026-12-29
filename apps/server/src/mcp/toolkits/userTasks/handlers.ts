import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { UserTaskError } from "@t3tools/contracts/userTask";
import * as Effect from "effect/Effect";
import * as UserTasks from "../../../userTasks.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { UserTasksToolkit } from "./tools.ts";

const toFailure = (error: UserTaskError) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message:
      error._tag === "UserTaskNotFoundError"
        ? `${error.message} Call t3_user_tasks_list.`
        : error.message,
  });

export const layer = McpToolAccess.toLayer(UserTasksToolkit, {
  t3_user_tasks_list: McpToolAccess.reads(({ includeDone }) =>
    UserTasks.UserTasks.pipe(
      Effect.flatMap((userTasks) => userTasks.list()),
      Effect.map(({ tasks }) => ({
        tasks: includeDone === true ? tasks : tasks.filter(({ status }) => status !== "done"),
      })),
      Effect.mapError(toFailure),
    ),
  ),
  t3_user_tasks_update: McpToolAccess.writes(
    (input) =>
      UserTasks.UserTasks.pipe(
        Effect.flatMap((userTasks) => userTasks.change(input)),
        Effect.map(({ tasks, changedIds }) => ({
          changed: tasks.filter(({ id }) => changedIds.includes(id)),
        })),
        Effect.mapError(toFailure),
      ),
    { linkedCallers: { refused: "change this environment's tasks list" } },
  ),
});
