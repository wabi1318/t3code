import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import {
  buildLaterNoteStartInput,
  isStartableLaterNote,
  resolveBoardColumn,
  resolveBoardStartTarget,
  threadSupportsCompaction,
  type BoardColumn,
} from "./board.logic";

const NOW = "2026-06-20T12:00:00.000Z";
const SNOOZED_AT = "2026-06-20T11:00:00.000Z";
const WAKE_AT = "2026-06-20T18:00:00.000Z";
const NEVER_WAKES = "9999-12-31T23:59:59.000Z";
const failedRuntime = {
  status: "failed" as const,
  activeRunId: null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: "boom",
  updatedAt: "2026-06-20T10:00:00.000Z",
};

describe("resolveBoardColumn", () => {
  it.each<{
    readonly name: string;
    readonly overrides: ThreadFixtureOverrides;
    readonly working: boolean;
    readonly column: BoardColumn | null;
  }>([
    {
      name: "a finished thread waits for review",
      overrides: { latestUserMessageAt: SNOOZED_AT },
      working: false,
      column: "review",
    },
    {
      name: "a note brought back to the board waits for the user to send it",
      overrides: { latestUserMessageAt: null, latestRun: null },
      working: false,
      column: "needs-action",
    },
    { name: "a running thread is working", overrides: {}, working: true, column: "working" },
    {
      name: "a pending approval needs action",
      overrides: { hasPendingApprovals: true },
      working: false,
      column: "needs-action",
    },
    {
      name: "a question for the user needs action",
      overrides: { hasPendingUserInput: true },
      working: false,
      column: "needs-action",
    },
    {
      name: "a guest request on a running thread needs action",
      overrides: { pendingGuestMessageCount: 1 },
      working: true,
      column: "needs-action",
    },
    {
      name: "a failed run needs action",
      overrides: { runtime: failedRuntime },
      working: false,
      column: "needs-action",
    },
    {
      name: "a ready plan needs action",
      overrides: { interactionMode: "plan", hasActionableProposedPlan: true },
      working: false,
      column: "needs-action",
    },
    {
      name: "a snooze outranks running work",
      overrides: { snoozedUntil: WAKE_AT, snoozedAt: SNOOZED_AT },
      working: true,
      column: "snoozed",
    },
    {
      name: "a snooze with no wake time is set aside for later",
      overrides: { snoozedUntil: NEVER_WAKES, snoozedAt: SNOOZED_AT },
      working: true,
      column: "later",
    },
    {
      name: "a thread snoozed after it settled shows as snoozed, as in the sidebar",
      overrides: { settledOverride: "settled", snoozedUntil: WAKE_AT, snoozedAt: SNOOZED_AT },
      working: false,
      column: "snoozed",
    },
    {
      name: "a settled thread leaves the board",
      overrides: { settledOverride: "settled" },
      working: false,
      column: null,
    },
  ])("$name", ({ overrides, working, column }) => {
    expect(
      resolveBoardColumn(makeThreadFixture(overrides), { now: NOW, configLoaded: true, working }),
    ).toBe(column);
  });

  it("ignores snoozes and settles until the environment's config loads", () => {
    const snoozed = makeThreadFixture({
      latestUserMessageAt: SNOOZED_AT,
      snoozedUntil: WAKE_AT,
      snoozedAt: SNOOZED_AT,
    });
    const settled = makeThreadFixture({
      latestUserMessageAt: SNOOZED_AT,
      settledOverride: "settled",
    });

    expect(resolveBoardColumn(snoozed, { now: NOW, configLoaded: false, working: false })).toBe(
      "review",
    );
    expect(resolveBoardColumn(settled, { now: NOW, configLoaded: false, working: false })).toBe(
      "review",
    );
  });
});

describe("resolveBoardStartTarget", () => {
  it.each<{
    readonly name: string;
    readonly filteredProjects: readonly string[] | null;
    readonly filtered: boolean;
    readonly defaultProjects?: readonly string[];
    /** The machine answered without the permission. */
    readonly refused?: string;
    /** The machine has not said yet whether this client may start threads. */
    readonly undecided?: string;
    readonly offline?: string;
    readonly typedFor?: string;
    readonly target: ReturnType<typeof resolveBoardStartTarget<string>>;
  }>([
    {
      name: "the default project while the board shows every project",
      filteredProjects: null,
      filtered: false,
      target: { _tag: "ready", project: "default" },
    },
    {
      name: "the default project on another machine when this one is read-only",
      filteredProjects: null,
      filtered: false,
      defaultProjects: ["read-only", "other-machine"],
      refused: "read-only",
      target: { _tag: "ready", project: "other-machine" },
    },
    {
      name: "no fallback to the default project while the filtered one is not here",
      filteredProjects: null,
      filtered: true,
      target: { _tag: "unavailable" },
    },
    {
      name: "no fallback when every member of the filtered project is archived",
      filteredProjects: [],
      filtered: true,
      target: { _tag: "unavailable" },
    },
    {
      name: "the member this client can reach and start threads in",
      filteredProjects: ["read-only", "offline", "online"],
      filtered: true,
      refused: "read-only",
      offline: "offline",
      target: { _tag: "ready", project: "online" },
    },
    {
      name: "the project by name when its machine is not connected",
      filteredProjects: ["offline"],
      filtered: true,
      offline: "offline",
      target: { _tag: "offline", project: "offline" },
    },
    {
      name: "a machine that has not answered about permissions is offline, not refused",
      filteredProjects: ["read-only", "undecided"],
      filtered: true,
      refused: "read-only",
      undecided: "undecided",
      target: { _tag: "offline", project: "undecided" },
    },
    {
      name: "the machine a text was typed for, even while another one is reachable",
      filteredProjects: ["offline", "online"],
      filtered: true,
      offline: "offline",
      typedFor: "offline",
      target: { _tag: "offline", project: "offline" },
    },
    {
      name: "no other project once the one a text was typed for is gone",
      filteredProjects: ["online"],
      filtered: true,
      typedFor: "removed",
      target: { _tag: "unavailable" },
    },
    {
      name: "the project by name when this client may not start threads in it",
      filteredProjects: ["read-only"],
      filtered: true,
      refused: "read-only",
      target: { _tag: "forbidden", project: "read-only" },
    },
  ])(
    "$name",
    ({
      filteredProjects,
      filtered,
      defaultProjects,
      refused,
      undecided,
      offline,
      typedFor,
      target,
    }) => {
      expect(
        resolveBoardStartTarget({
          filteredProjects,
          filtered,
          defaultProjects: defaultProjects ?? ["default"],
          isTypedFor: typedFor === undefined ? undefined : (project) => project === typedFor,
          canStartIn: (project) => project !== refused && project !== undecided,
          isRefused: (project) => project === refused,
          isConnected: (project) => project !== offline,
        }),
      ).toEqual(target);
    },
  );
});

describe("isStartableLaterNote", () => {
  const laterNote = (title: string, overrides: ThreadFixtureOverrides = {}) =>
    makeThreadFixture({
      title,
      latestUserMessageAt: null,
      latestRun: null,
      snoozedAt: SNOOZED_AT,
      snoozedUntil: NEVER_WAKES,
      ...overrides,
    });

  it.each([
    { title: "Add a license", expected: true },
    { title: "Fix thread 2 words", expected: true },
    { title: "Thread 2", expected: true },
    { title: "New thread", expected: false },
    { title: "New thread ", expected: false },
    { title: "Parent thread 12", expected: false },
    { title: "   ", expected: false },
  ])("title $title is startable: $expected", ({ title, expected }) => {
    expect(isStartableLaterNote(laterNote(title), { now: NOW })).toBe(expected);
  });

  it("requires an active indefinite snooze and no messages", () => {
    expect(isStartableLaterNote(laterNote("Add a license"), { now: NOW })).toBe(true);
    expect(
      isStartableLaterNote(laterNote("Add a license", { snoozedUntil: null, snoozedAt: null }), {
        now: NOW,
      }),
    ).toBe(false);
    expect(
      isStartableLaterNote(laterNote("Add a license", { snoozedUntil: WAKE_AT }), { now: NOW }),
    ).toBe(false);
    expect(
      isStartableLaterNote(laterNote("Add a license", { latestUserMessageAt: SNOOZED_AT }), {
        now: NOW,
      }),
    ).toBe(false);
    expect(
      isStartableLaterNote(laterNote("Add a license", { hasPendingApprovals: true }), {
        now: NOW,
      }),
    ).toBe(false);
  });
});

describe("buildLaterNoteStartInput", () => {
  const note = makeThreadFixture({ title: "Add a license" });
  const start = {
    messageId: MessageId.make("message-1"),
    createdAt: NOW,
    modelSelection: note.modelSelection,
    runtimeMode: "full-access" as const,
  };

  it("sends the note as the first message and lets the server retitle the thread", () => {
    const input = buildLaterNoteStartInput(note, { ...start, worktree: null });
    expect(input).toMatchObject({
      commandId: CommandId.make(`later-note-start:${note.id}`),
      threadId: note.id,
      message: { text: "Add a license", attachments: [] },
      titleSeed: "Add a license",
      dispatchMode: "start",
    });
    expect(input.bootstrap).toBeUndefined();
  });

  it("reuses the same command id for every device starting the note", () => {
    expect(buildLaterNoteStartInput(note, { ...start, worktree: null }).commandId).toBe(
      buildLaterNoteStartInput(note, { ...start, worktree: null }).commandId,
    );
  });

  it.each([
    {
      name: "a Git checkout starts from its branch",
      worktree: { projectCwd: "/repo", baseBranch: "main", startFromOrigin: true },
      prepareWorktree: { projectCwd: "/repo", baseBranch: "main", startFromOrigin: true },
    },
    {
      // A base ref sent for a plain folder would replace the one its composer remembers.
      name: "a plain folder leaves the base to the one it remembers",
      worktree: { projectCwd: "/tasks", plainProjectBaseBranch: "develop", startFromOrigin: false },
      prepareWorktree: { projectCwd: "/tasks", plainProjectBaseBranch: "develop" },
    },
    {
      name: "a plain folder with no remembered base sends none",
      worktree: { projectCwd: "/tasks", plainProjectBaseBranch: "", startFromOrigin: false },
      prepareWorktree: { projectCwd: "/tasks" },
    },
  ])("$name", ({ worktree, prepareWorktree }) => {
    const input = buildLaterNoteStartInput(note, { ...start, worktree });
    expect(input.bootstrap?.prepareWorktree).toEqual(prepareWorktree);
    expect(input.bootstrap?.existingThread).toEqual({
      projectId: note.projectId,
      title: note.title,
    });
  });
});

function providerWithCommands(
  slashCommands: ServerProvider["slashCommands"],
  workspaceSlashCommands?: ServerProvider["slashCommands"],
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands,
    skills: [],
    ...(workspaceSlashCommands === undefined
      ? {}
      : {
          workspaceSnapshots: [
            {
              cwd: "/project",
              checkedAt: "2026-01-01T00:00:00.000Z",
              slashCommands: workspaceSlashCommands,
              skills: [],
            },
          ],
        }),
  };
}

describe("threadSupportsCompaction", () => {
  const thread = makeThreadFixture({ latestUserMessageAt: NOW });
  const project = { workspaceRoot: "/project" };

  it.each([
    { label: "provider advertises compact", commands: [{ name: "compact" }], supports: true },
    { label: "provider has no compact command", commands: [], supports: false },
    {
      label: "workspace snapshot omits compact",
      commands: [{ name: "compact" }],
      workspaceCommands: [],
      supports: false,
    },
  ])("$label", ({ commands, workspaceCommands, supports }) => {
    expect(
      threadSupportsCompaction({
        thread,
        project,
        providers: [providerWithCommands(commands, workspaceCommands)],
      }),
    ).toBe(supports);
  });
});
