import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  ForwardCompatibleArray,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

// The user's own to-do list, not agent work: delegated tasks, scheduled tasks and an agent's
// plan are separate features.

/**
 * Derived from the title and how many tasks share it, so it survives moves and restarts but
 * changes when the task is renamed or a same-title task is added or removed.
 */
export const UserTaskId = TrimmedNonEmptyString.pipe(Schema.brand("UserTaskId"));
export type UserTaskId = typeof UserTaskId.Type;

export const UserTaskStatus = Schema.Literals(["todo", "in_progress", "on_hold", "done"]);
export type UserTaskStatus = typeof UserTaskStatus.Type;

export const UserTaskPriority = Schema.Literals(["low", "normal", "high"]);
export type UserTaskPriority = typeof UserTaskPriority.Type;

export const UserTask = Schema.Struct({
  id: UserTaskId,
  title: Schema.String,
  status: UserTaskStatus,
  priority: UserTaskPriority,
  note: Schema.String,
  /** The thread the task came from. It may be settled or gone. */
  thread: Schema.optional(
    Schema.Struct({
      environmentId: Schema.NullOr(EnvironmentId),
      threadId: ThreadId,
      label: Schema.optional(Schema.String),
    }),
  ),
});
export type UserTask = typeof UserTask.Type;

export const UserTaskListInput = Schema.Struct({});
export type UserTaskListInput = typeof UserTaskListInput.Type;

/** In the user's own order. */
export const UserTaskList = Schema.Struct({ tasks: ForwardCompatibleArray(UserTask) });
export type UserTaskList = typeof UserTaskList.Type;

const UserTaskTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(500));
const UserTaskNote = Schema.String.check(Schema.isMaxLength(20_000));

export const UserTaskChangeInput = Schema.Struct({
  add: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        title: UserTaskTitle,
        note: Schema.optionalKey(UserTaskNote),
        status: Schema.optionalKey(UserTaskStatus),
        priority: Schema.optionalKey(UserTaskPriority),
        threadLink: Schema.optionalKey(
          Schema.String.check(Schema.isMaxLength(2_000)).annotate({
            description: "The source thread's `link`, verbatim.",
          }),
        ),
      }),
    ).check(Schema.isMaxLength(100)),
  ),
  edit: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: UserTaskId,
        title: Schema.optionalKey(UserTaskTitle),
        note: Schema.optionalKey(UserTaskNote),
        status: Schema.optionalKey(UserTaskStatus),
        priority: Schema.optionalKey(UserTaskPriority),
      }),
    ).check(Schema.isMaxLength(100)),
  ),
  move: Schema.optionalKey(
    Schema.Struct({
      id: UserTaskId,
      beforeId: Schema.NullOr(UserTaskId).annotate({ description: "Null moves it last." }),
    }),
  ),
  remove: Schema.optionalKey(Schema.Array(UserTaskId).check(Schema.isMaxLength(100))),
});
export type UserTaskChangeInput = typeof UserTaskChangeInput.Type;

export const UserTaskChangeResult = Schema.Struct({
  ...UserTaskList.fields,
  /** Edited tasks, then added ones, in input order. A rename gives a task a new id. */
  changedIds: Schema.Array(UserTaskId),
});
export type UserTaskChangeResult = typeof UserTaskChangeResult.Type;

export class UserTaskNotFoundError extends Schema.TaggedError<UserTaskNotFoundError>()(
  "UserTaskNotFoundError",
  { taskId: UserTaskId },
) {
  override get message(): string {
    return `No task has id ${this.taskId}. It was renamed or removed since the list was read.`;
  }
}

export class UserTaskThreadLinkError extends Schema.TaggedError<UserTaskThreadLinkError>()(
  "UserTaskThreadLinkError",
  { title: Schema.String },
) {
  override get message(): string {
    return `The threadLink of "${this.title}" is not a T3 Code thread link.`;
  }
}

export class UserTaskFileError extends Schema.TaggedError<UserTaskFileError>()(
  "UserTaskFileError",
  { operation: Schema.Literals(["read", "write"]), cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not ${this.operation} the tasks file.`;
  }
}

export const UserTaskError = Schema.Union([
  UserTaskNotFoundError,
  UserTaskThreadLinkError,
  UserTaskFileError,
]);
export type UserTaskError = typeof UserTaskError.Type;
