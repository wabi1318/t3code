import {
  type UserTaskChangeInput,
  type UserTaskChangeResult,
  type UserTaskError,
  UserTaskFileError,
  type UserTaskList,
} from "@t3tools/contracts/userTask";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { resolveSymlinkTarget } from "@t3tools/shared/symlink";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import { changeUserTasks, parseUserTasks } from "./userTaskFile.ts";

const CHANGE_ATTEMPTS = 5;

class TasksFileChanged extends Schema.TaggedError<TasksFileChanged>()("TasksFileChanged", {}) {}
const isTasksFileChanged = Schema.is(TasksFileChanged);
const isUserTaskFileError = Schema.is(UserTaskFileError);

/** The user's own to-do list in one Markdown file people may edit. A save rereads and redoes the
 * change just before replacing it, but an external save between that reread and the replace can
 * still be lost. Subscribers see changes here and changes made to the file elsewhere. */
export class UserTasks extends Context.Service<
  UserTasks,
  {
    readonly list: () => Effect.Effect<UserTaskList, UserTaskFileError>;
    readonly subscribe: () => Stream.Stream<UserTaskList, UserTaskFileError>;
    /** Applies every change in one write, or none of them. */
    readonly change: (
      input: UserTaskChangeInput,
    ) => Effect.Effect<UserTaskChangeResult, UserTaskError>;
  }
>()("t3/userTasks") {}

const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, "todo.md");
  const writes = yield* Semaphore.make(1);
  // Every change re-emits the whole list, so slow subscribers need only the newest signal.
  const changes = yield* PubSub.sliding<void>(1);

  const read = fs.readFileString(filePath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(""),
    ),
    Effect.mapError((cause) => new UserTaskFileError({ operation: "read", cause })),
  );

  const list = Effect.fn("UserTasks.list")(function* () {
    return { tasks: parseUserTasks(yield* read) };
  });

  const watcherScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(watcherScope, Exit.void));

  const watchForChanges = (ready: Deferred.Deferred<void>) => {
    const markReady = () => Deferred.doneUnsafe(ready, Exit.void);
    return Effect.gen(function* () {
      const targetPath = yield* resolveSymlinkTarget(filePath).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      const directory = path.dirname(targetPath);
      const fileName = path.basename(targetPath);
      const resolvedTargetPath = path.resolve(targetPath);
      return fs.watch(directory, { onReady: markReady }).pipe(
        Stream.filter(
          (event) =>
            event.path === fileName ||
            event.path === targetPath ||
            path.resolve(directory, event.path) === resolvedTargetPath,
        ),
        Stream.as(undefined),
      );
    }).pipe(Stream.unwrap);
  };

  let activeWatcher: Deferred.Deferred<void> | undefined;

  const ensureWatcher = Effect.suspend(() => {
    if (activeWatcher !== undefined) return Deferred.await(activeWatcher);
    const ready = Deferred.makeUnsafe<void>();
    const finish = Effect.sync(() => {
      if (activeWatcher === ready) activeWatcher = undefined;
      Deferred.doneUnsafe(ready, Exit.void);
    });
    return Effect.gen(function* () {
      activeWatcher = ready;
      yield* watchForChanges(ready).pipe(
        Stream.debounce(Duration.millis(100)),
        Stream.runForEach(() => PubSub.publish(changes, undefined)),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not watch the tasks file for external changes.", { cause }),
        ),
        Effect.ensuring(finish),
        Effect.forkIn(watcherScope),
      );
    }).pipe(
      Effect.uninterruptible,
      Effect.catchCause((cause) =>
        finish.pipe(
          Effect.andThen(
            Effect.logWarning("Could not watch the tasks file for external changes.", { cause }),
          ),
        ),
      ),
      Effect.andThen(Deferred.await(ready)),
    );
  });

  const subscribe: UserTasks["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* ensureWatcher;
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(list()),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list())),
        ).pipe(Stream.changes);
      }),
    );

  const writeIfUnchanged = (expected: string, contents: string) =>
    writeFileStringAtomically({
      filePath,
      contents,
      beforeRename: read.pipe(
        Effect.flatMap((current) =>
          current === expected ? Effect.void : Effect.fail(new TasksFileChanged()),
        ),
      ),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError((cause) =>
        isTasksFileChanged(cause) || isUserTaskFileError(cause)
          ? cause
          : new UserTaskFileError({ operation: "write", cause }),
      ),
    );

  const change: UserTasks["Service"]["change"] = Effect.fn("UserTasks.change")(
    function* (input) {
      const result = yield* Effect.gen(function* () {
        const text = yield* read;
        const next = yield* Effect.fromResult(changeUserTasks(text, input));
        if (next.text !== text) {
          yield* writeIfUnchanged(text, next.text);
          yield* PubSub.publish(changes, undefined);
        }
        return { tasks: next.tasks, changedIds: next.changedIds };
      }).pipe(
        Effect.retry({
          times: CHANGE_ATTEMPTS - 1,
          while: isTasksFileChanged,
        }),
        Effect.catchTags({
          TasksFileChanged: (error) =>
            Effect.fail(new UserTaskFileError({ operation: "write", cause: error })),
        }),
      );
      return result;
    },
    // Uninterruptible so a cancelled request cannot write without telling subscribers.
    Effect.uninterruptible,
    writes.withPermits(1),
  );

  return UserTasks.of({ list, subscribe, change });
});

export const layer = Layer.effect(UserTasks, make);
