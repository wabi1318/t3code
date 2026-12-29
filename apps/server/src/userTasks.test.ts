import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UserTaskChangeInput } from "@t3tools/contracts/userTask";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "./config.ts";
import { changeUserTasks, parseUserTasks } from "./userTaskFile.ts";
import * as UserTasks from "./userTasks.ts";

const LINK = "[Login page](t3-thread://v2/env-1/thread-1)";

// What raytodo writes, plus Markdown a person may keep in the same file.
const FILE = `# Work

- [ ] Reply to the review <!-- triage:high -->
  > Three options.
  >
  > The second is shorter.
  > ${LINK}
- [/] Read the results
  by Friday
- [-] Wait for the quote <!-- term:week --> <!-- triage:low -->
* [X] Make the data

\`\`\`md
- [ ] not a task
\`\`\`

Closing words.
`;

const idOf = (text: string, title: string) =>
  parseUserTasks(text).find((task) => task.title === title)!.id;

const change = (text: string, input: UserTaskChangeInput) =>
  Result.getOrThrow(changeUserTasks(text, input));

describe("tasks file", () => {
  it("reads raytodo's checklist and leaves the rest of the file alone", () => {
    const tasks = parseUserTasks(FILE);
    assert.deepStrictEqual(
      tasks.map(({ title, status, priority }) => [title, status, priority]),
      [
        ["Reply to the review", "todo", "high"],
        ["Read the results", "in_progress", "normal"],
        ["Wait for the quote", "on_hold", "low"],
        ["Make the data", "done", "normal"],
      ],
    );
    assert.strictEqual(tasks[0]!.note, "Three options.\n\nThe second is shorter.");
    assert.deepInclude(tasks[0]!.thread, {
      threadId: ThreadId.make("thread-1"),
      label: "Login page",
    });
    assert.strictEqual(change(FILE, {}).text, FILE);
    const crlf = FILE.replaceAll("\n", "\r\n");
    assert.strictEqual(change(crlf, {}).text, crlf);
  });

  it("edits one task in place and keeps what it was not asked to change", () => {
    const review = idOf(FILE, "Reply to the review");
    const quote = idOf(FILE, "Wait for the quote");
    const { text, tasks, changedIds } = change(FILE, {
      edit: [
        { id: review, note: "Sent.\r\n\r\nWaiting.", status: "done", priority: "normal" },
        { id: quote, title: "Chase the\nquote", priority: "high" },
      ],
    });
    assert.strictEqual(
      text,
      FILE.replace("- [ ] Reply to the review <!-- triage:high -->", "- [x] Reply to the review")
        .replace(
          "  > Three options.\n  >\n  > The second is shorter.",
          "  > Sent.\n  >\n  > Waiting.",
        )
        .replace(
          "Wait for the quote <!-- term:week --> <!-- triage:low -->",
          "Chase the quote <!-- term:week --> <!-- triage:high -->",
        ),
    );
    // Only the rename gave its task a new id.
    assert.deepStrictEqual(changedIds, [review, tasks[2]!.id]);
    assert.notStrictEqual(tasks[2]!.id, quote);
  });

  it("moves, removes and adds tasks with the lines that belong to them", () => {
    const results = idOf(FILE, "Read the results");
    const first = change(FILE, {
      move: { id: results, beforeId: idOf(FILE, "Reply to the review") },
      remove: [idOf(FILE, "Wait for the quote")],
    }).text;
    assert.include(first, "# Work\n\n- [/] Read the results\n  by Friday\n- [ ] Reply to the");
    assert.notInclude(first, "quote");

    const last = change(first, {
      move: { id: results, beforeId: null },
      add: [{ title: "Book a room", priority: "low", note: "For ten", threadLink: LINK }],
    }).text;
    assert.include(
      last,
      `* [X] Make the data\n- [/] Read the results\n  by Friday\n- [ ] Book a room <!-- triage:low -->\n  > For ten\n  > ${LINK}\n\n\`\`\`md`,
    );
  });

  it("starts a file, and does not write a task into an unclosed code block", () => {
    const add = [{ title: "First" }];
    assert.strictEqual(change("", { add }).text, "- [ ] First\n");
    assert.strictEqual(change("# Mine", { add }).text, "# Mine\n- [ ] First\n");
    assert.strictEqual(change("```\ncode\n", { add }).tasks.length, 1);
  });

  it("tells apart tasks with the same title", () => {
    const text = "- [ ] Call\n- [ ] Call\n";
    const [first, second] = parseUserTasks(text);
    assert.strictEqual(
      change(text, { edit: [{ id: second!.id, status: "done" }] }).text,
      "- [ ] Call\n- [x] Call\n",
    );

    const remaining = "- [ ] Call\n";
    for (const input of [
      { edit: [{ id: first!.id, status: "done" as const }] },
      { remove: [first!.id] },
    ]) {
      const result = changeUserTasks(remaining, input);
      assert.strictEqual(Result.isFailure(result) && result.failure._tag, "UserTaskNotFoundError");
      assert.strictEqual(parseUserTasks(remaining)[0]?.status, "todo");
      assert.strictEqual(change(remaining, {}).text, remaining);
    }
  });

  it("refuses a whole change when one part of it cannot apply", () => {
    const id = idOf(FILE, "Make the data");
    const gone = changeUserTasks(change(FILE, { remove: [id] }).text, {
      add: [{ title: "New" }],
      edit: [{ id, status: "todo" }],
    });
    assert.strictEqual(Result.isFailure(gone) && gone.failure._tag, "UserTaskNotFoundError");
    const badLink = changeUserTasks("", {
      add: [{ title: "New", threadLink: "https://example.com" }],
    });
    assert.strictEqual(
      Result.isFailure(badLink) && badLink.failure._tag,
      "UserTaskThreadLinkError",
    );
  });
});

const layer = UserTasks.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-user-tasks-" })),
  Layer.provideMerge(NodeServices.layer),
);

const layerWithTaskFs = (taskFs: FileSystem.FileSystem, path: Path.Path) =>
  UserTasks.layer.pipe(
    Layer.provide(
      Layer.mergeAll(Layer.succeed(FileSystem.FileSystem, taskFs), Layer.succeed(Path.Path, path)),
    ),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-user-tasks-watch-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

const layerWithWatch = (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  watching: Deferred.Deferred<string>,
  event: Deferred.Deferred<void>,
) => {
  const taskFs = FileSystem.FileSystem.of({
    ...fs,
    watch: (directory, options) =>
      Stream.unwrap(
        Effect.gen(function* () {
          yield* Deferred.succeed(watching, directory);
          options?.onReady?.();
          return Stream.fromEffect(Deferred.await(event)).pipe(
            Stream.map(() => ({ _tag: "Update", path: "todo.md" }) as const),
            Stream.concat(Stream.never),
          );
        }),
      ),
  });
  return layerWithTaskFs(taskFs, path);
};

it.layer(layer)("UserTasks", (it) => {
  it.effect("streams changes and keeps edits made to the file by hand", () =>
    Effect.gen(function* () {
      const userTasks = yield* UserTasks.UserTasks;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const subscribed = yield* Deferred.make<void>();
      const lists = yield* userTasks.subscribe().pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.map(({ tasks }) => tasks.map(({ title }) => title)),
        Stream.takeUntil((titles) => titles.includes("Second")),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(subscribed);

      yield* userTasks.change({ add: [{ title: "First" }] });
      yield* fs.writeFileString(path.join(stateDir, "todo.md"), "- [ ] First\n- [ ] By hand\n");
      yield* userTasks.change({ add: [{ title: "Second" }] });

      const seen = yield* Fiber.join(lists);
      assert.deepStrictEqual(seen[0], []);
      assert.deepStrictEqual(seen.at(-1), ["First", "By hand", "Second"]);
    }),
  );

  it.effect("keeps every task when changes arrive together", () =>
    Effect.gen(function* () {
      const userTasks = yield* UserTasks.UserTasks;
      const before = (yield* userTasks.list()).tasks.length;
      yield* Effect.forEach(
        ["a", "b", "c", "d"],
        (title) => userTasks.change({ add: [{ title }] }),
        { concurrency: "unbounded" },
      );
      assert.strictEqual((yield* userTasks.list()).tasks.length, before + 4);
    }),
  );
});

it.effect("shows a linked tasks file replaced in its folder and keeps the link on changes", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const watching = yield* Deferred.make<string>();
    const event = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const userTasks = yield* UserTasks.UserTasks;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const sharedDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-user-tasks-shared-" });
      const sharedPath = path.join(sharedDir, "todo.md");
      yield* fs.writeFileString(sharedPath, "- [ ] Shared\n");
      const tasksPath = path.join(stateDir, "todo.md");
      yield* fs.symlink(sharedPath, tasksPath);

      const subscribed = yield* Deferred.make<void>();
      const replaced = yield* Deferred.make<void>();
      const lists = yield* userTasks.subscribe().pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.map(({ tasks }) => tasks.map(({ title, status }) => [title, status] as const)),
        Stream.tap((tasks) =>
          tasks.some(([title, status]) => title === "Added" && status === "todo")
            ? Deferred.succeed(replaced, undefined)
            : Effect.void,
        ),
        Stream.takeUntil((tasks) => tasks.some(([title]) => title === "From T3")),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(subscribed);
      assert.equal(yield* Deferred.await(watching), sharedDir);

      const tempPath = path.join(sharedDir, "todo.tmp");
      yield* fs.writeFileString(tempPath, "- [x] Shared\n- [ ] Added\n");
      yield* fs.rename(tempPath, sharedPath);
      yield* Deferred.succeed(event, undefined).pipe(
        Effect.delay(1),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* TestClock.adjust("1 second");
      yield* Deferred.await(replaced);

      yield* userTasks.change({ add: [{ title: "From T3" }] });
      const seen = yield* Fiber.join(lists);
      assert.deepStrictEqual(seen, [
        [["Shared", "todo"]],
        [
          ["Shared", "done"],
          ["Added", "todo"],
        ],
        [
          ["Shared", "done"],
          ["Added", "todo"],
          ["From T3", "todo"],
        ],
      ]);
      assert.equal(yield* fs.readLink(tasksPath), sharedPath);
      assert.equal(
        yield* fs.readFileString(sharedPath),
        "- [x] Shared\n- [ ] Added\n- [ ] From T3\n",
      );
    }).pipe(Effect.provide(layerWithWatch(fs, path, watching, event)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("shows a plain tasks file created after startup", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const watching = yield* Deferred.make<string>();
    const event = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const userTasks = yield* UserTasks.UserTasks;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const tasksPath = path.join(stateDir, "todo.md");

      const subscribed = yield* Deferred.make<void>();
      const created = yield* Deferred.make<void>();
      const lists = yield* userTasks.subscribe().pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.map(({ tasks }) => tasks.map(({ title }) => title)),
        Stream.tap((titles) =>
          titles.includes("Created") ? Deferred.succeed(created, undefined) : Effect.void,
        ),
        Stream.takeUntil((titles) => titles.includes("Created")),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(subscribed);
      assert.equal(yield* Deferred.await(watching), stateDir);

      yield* fs.writeFileString(tasksPath, "- [ ] Created\n");
      yield* Deferred.succeed(event, undefined).pipe(
        Effect.delay(1),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* TestClock.adjust("1 second");
      yield* Deferred.await(created);
      assert.deepStrictEqual(yield* Fiber.join(lists), [[], ["Created"]]);
    }).pipe(Effect.provide(layerWithWatch(fs, path, watching, event)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("reapplies a change when the tasks file changes before the write", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    let raced = false;
    const racingFs = FileSystem.FileSystem.of({
      ...fs,
      readLink: (filePath) =>
        raced
          ? fs.readLink(filePath)
          : Effect.gen(function* () {
              raced = true;
              yield* fs.writeFileString(filePath, "- [ ] External\n");
              return yield* fs.readLink(filePath);
            }),
    });
    yield* Effect.gen(function* () {
      const userTasks = yield* UserTasks.UserTasks;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const tasksPath = path.join(stateDir, "todo.md");
      yield* fs.writeFileString(tasksPath, "- [ ] Before\n");

      const result = yield* userTasks.change({ add: [{ title: "From T3" }] });
      assert.deepStrictEqual(
        result.tasks.map(({ title }) => title),
        ["External", "From T3"],
      );
      assert.equal(yield* fs.readFileString(tasksPath), "- [ ] External\n- [ ] From T3\n");
    }).pipe(Effect.provide(layerWithTaskFs(racingFs, path)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("retries watching after a failed watch", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const watching = yield* Deferred.make<string>();
    const event = yield* Deferred.make<void>();
    let watches = 0;
    const taskFs = FileSystem.FileSystem.of({
      ...fs,
      watch: (directory, options) => {
        watches += 1;
        if (watches === 1) {
          return Stream.fail(
            PlatformError.systemError({
              _tag: "Unknown",
              module: "FileSystem",
              method: "watch",
              description: "watch failed",
              pathOrDescriptor: directory,
            }),
          );
        }
        return Stream.unwrap(
          Effect.gen(function* () {
            yield* Deferred.succeed(watching, directory);
            options?.onReady?.();
            return Stream.fromEffect(Deferred.await(event)).pipe(
              Stream.map(() => ({ _tag: "Update", path: "todo.md" }) as const),
              Stream.concat(Stream.never),
            );
          }),
        );
      },
    });
    yield* Effect.gen(function* () {
      const userTasks = yield* UserTasks.UserTasks;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const tasksPath = path.join(stateDir, "todo.md");

      const first = yield* userTasks.subscribe().pipe(Stream.take(1), Stream.runCollect);
      assert.deepStrictEqual(first[0]?.tasks, []);

      const subscribed = yield* Deferred.make<void>();
      const created = yield* Deferred.make<void>();
      const lists = yield* userTasks.subscribe().pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.map(({ tasks }) => tasks.map(({ title }) => title)),
        Stream.tap((titles) =>
          titles.includes("Added") ? Deferred.succeed(created, undefined) : Effect.void,
        ),
        Stream.takeUntil((titles) => titles.includes("Added")),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(subscribed);
      assert.equal(yield* Deferred.await(watching), stateDir);

      yield* fs.writeFileString(tasksPath, "- [ ] Added\n");
      yield* Deferred.succeed(event, undefined).pipe(
        Effect.delay(1),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* TestClock.adjust("1 second");
      yield* Deferred.await(created);
      assert.deepStrictEqual(yield* Fiber.join(lists), [[], ["Added"]]);
      assert.equal(watches, 2);
    }).pipe(Effect.provide(layerWithTaskFs(taskFs, path)));
  }).pipe(Effect.provide(NodeServices.layer)),
);
