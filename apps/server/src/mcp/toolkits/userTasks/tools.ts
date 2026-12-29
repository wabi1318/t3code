import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { UserTask, UserTaskChangeInput } from "@t3tools/contracts/userTask";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as UserTasks from "../../../userTasks.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    UserTasks.UserTasks,
  ],
};

const UserTasksListTool = Tool.make("t3_user_tasks_list", {
  ...shared,
  description:
    "List the user's own to-do list, the Tasks page in T3 Code, in their order. Not your plan, delegated tasks, or scheduled tasks.",
  parameters: Schema.Struct({
    includeDone: Schema.optionalKey(Schema.Boolean.annotate({ description: "Default false." })),
  }),
  success: Schema.Struct({ tasks: Schema.Array(UserTask) }),
})
  .annotate(Tool.Title, "List the user's tasks")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const UserTasksUpdateTool = Tool.make("t3_user_tasks_update", {
  ...shared,
  description:
    "Change the user's own to-do list (Tasks page), only when they ask. To collect tasks from their threads: read the unsettled and recently settled ones with `t3_thread_list` and `t3_thread_read`, keep what is left for the user to do, drop what `t3_user_tasks_list` with `includeDone` already has, and show the rest as a numbered list. Add only the ones they pick, each with its `threadLink`.",
  parameters: UserTaskChangeInput,
  success: Schema.Struct({ changed: Schema.Array(UserTask) }),
})
  .annotate(Tool.Title, "Update the user's tasks")
  .annotate(Tool.Destructive, true);

export const UserTasksToolkit = Toolkit.make(UserTasksListTool, UserTasksUpdateTool);
