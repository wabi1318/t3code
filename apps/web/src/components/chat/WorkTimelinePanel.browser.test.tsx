import "~/index.css";

import * as DateTime from "effect/DateTime";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { formatShortTimestamp } from "../../timestampFormat";
import { RightPanelTabs } from "../RightPanelTabs";
import { WorkTimelineBody } from "./WorkTimelinePanel";

const noop = () => {};

it("shows an empty thread without inventing tasks", async () => {
  await using screen = await render(<WorkTimelineBody items={[]} />, {
    router: false,
  });
  await expect.element(screen.getByText("0%", { exact: true })).not.toBeInTheDocument();
  await expect
    .element(screen.getByText("まだタスクがありません。", { exact: true }).first())
    .toBeVisible();
});

it("shows running work without a percent", async () => {
  await using screen = await render(
    <WorkTimelineBody
      items={[
        {
          type: "command_execution",
          id: "cmd",
          detail: `/bin/zsh -lc "cd /work && rg -n -g '*.tsx' 'task tree' src"`,
          activityStatus: "running",
        },
        {
          type: "file_change",
          id: "file",
          title: "Changed files",
          activityStatus: "completed",
          changes: [{ operation: "edit", path: "/work/threadWorkTimeline.ts" }],
        },
      ]}
    />,
    { router: false },
  );

  await expect.element(screen.getByText("1 件実行中", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("進行中", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("ファイル内で「task tree」を検索", { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByText("threadWorkTimeline.ts を編集", { exact: true }))
    .toBeVisible();
  await expect.element(screen.getByRole("progressbar")).not.toBeInTheDocument();
  await expect.element(screen.getByText("%", { exact: true })).not.toBeInTheDocument();
});

it("draws a child under its parent and lists every edited file", async () => {
  await using screen = await render(
    <WorkTimelineBody
      items={[
        {
          type: "command_execution",
          id: "parent",
          title: "Review the diff",
          activityStatus: "completed",
        },
        {
          type: "command_execution",
          id: "child",
          parentId: "parent",
          title: "Run the checks",
          activityStatus: "running",
        },
        {
          type: "file_change",
          id: "files",
          title: "Changed files",
          activityStatus: "completed",
          changes: [
            { operation: "edit", path: "/work/threadWorkTimeline.ts" },
            { operation: "edit", path: "/work/WorkTimelinePanel.tsx" },
          ],
        },
      ]}
    />,
    { router: false },
  );

  await expect.element(screen.getByText("2 ファイルを編集", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("threadWorkTimeline.ts", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("WorkTimelinePanel.tsx", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Parallel", { exact: true })).not.toBeInTheDocument();
  const child = screen.getByText("Run the checks", { exact: true }).element().closest("li");
  expect(child?.getAttribute("data-depth")).toBe("1");
  const parent = screen.getByText("Review the diff", { exact: true }).element().closest("li");
  expect(parent?.getAttribute("data-depth")).toBe("0");
});

it("shows the clock and a bracket when commands overlap", async () => {
  const lintStart = "2026-11-15T11:39:00.000Z";
  const lintEnd = "2026-11-15T11:40:30.000Z";
  const fmtStart = "2026-11-15T11:39:10.000Z";
  const fmtEnd = "2026-11-15T11:39:50.000Z";
  const clock = (iso: string) => formatShortTimestamp(iso, "locale");
  await using screen = await render(
    <WorkTimelineBody
      items={[
        {
          type: "command_execution",
          id: "lint",
          title: "Lint files",
          detail:
            "vp lint src && vp lint apps/web/src/components/chat/WorkTimelinePanel.tsx --max-warnings 0",
          activityStatus: "completed",
          startedAt: DateTime.makeUnsafe(lintStart),
          completedAt: DateTime.makeUnsafe(lintEnd),
        },
        {
          type: "command_execution",
          id: "fmt",
          title: "Format files",
          detail: "vp fmt src",
          activityStatus: "completed",
          startedAt: DateTime.makeUnsafe(fmtStart),
          completedAt: DateTime.makeUnsafe(fmtEnd),
        },
      ]}
    />,
    { router: false },
  );

  const lint = screen.getByText("ファイルの lint を実行", { exact: true }).element().closest("li");
  const fmt = screen.getByText("ファイルを整形", { exact: true }).element().closest("li");
  expect(fmt?.getAttribute("data-concurrent")).toBe("first");
  expect(lint?.getAttribute("data-concurrent")).toBe("last");
  await expect
    .element(screen.getByText(`${clock(lintStart)}–${clock(lintEnd)}`, { exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("vp fmt src", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("ファイルを整形", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Parallel", { exact: true })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Hide the rows that ran together" }))
    .not.toBeInTheDocument();

  const lintCommand = screen.getByRole("button", { name: /ファイルの lint を実行/ });
  expect(lintCommand.element().getAttribute("aria-expanded")).toBe("false");
  expect(lintCommand.element().querySelector("p")?.className).toContain("truncate");
  await lintCommand.click();
  const opened = screen.getByRole("button", { name: /ファイルの lint を実行/ });
  expect(opened.element().getAttribute("aria-expanded")).toBe("true");
  expect(opened.element().querySelector("p")?.className).not.toContain("truncate");
  await expect.element(screen.getByText("ファイルを整形", { exact: true })).toBeVisible();
});

it("opens the timeline from the surface list", async () => {
  const onAddWorkTimeline = vi.fn();
  await using screen = await render(
    <RightPanelTabs
      mode="inline"
      open
      keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
      getShortcutContext={() => ({
        terminalFocus: false,
        terminalOpen: false,
        previewFocus: false,
        previewOpen: false,
        isWeb: true,
        isDesktop: false,
      })}
      surfaces={[]}
      environmentId={null}
      activeSurfaceId={null}
      pendingSurfaceIds={new Set()}
      previewSessions={{}}
      desktopByTabId={{}}
      terminalLabelsById={new Map()}
      onActivate={noop}
      onCloseSurface={noop}
      onCloseSelectedSurfaces={noop}
      onCloseOtherSurfaces={noop}
      onCloseSurfacesToRight={noop}
      onCloseAllSurfaces={noop}
      onCopyFilePath={noop}
      onAddBrowser={noop}
      onAddBrowserInProfile={noop}
      onAddTerminal={noop}
      onAddDiff={noop}
      onAddFiles={noop}
      onAddWorkTimeline={onAddWorkTimeline}
      onAddPullRequest={noop}
      onAddPullRequests={noop}
      onAddDevice={noop}
      browserAvailable={false}
      terminalAvailable={false}
      diffAvailable={false}
      filesAvailable
      workTimelineAvailable
      pullRequestAvailable={false}
      pullRequestsAvailable={false}
      deviceAvailable={false}
    >
      {null}
    </RightPanelTabs>,
  );

  await expect.element(screen.getByRole("heading", { name: "Open a surface" })).toBeVisible();
  await screen.getByRole("button", { name: /Timeline/ }).click();
  expect(onAddWorkTimeline).toHaveBeenCalledOnce();
});
