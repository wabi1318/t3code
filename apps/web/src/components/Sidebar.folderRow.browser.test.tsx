import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

function pressModAlt(key: string) {
  const isMac = /mac/i.test(navigator.platform);
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      altKey: true,
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
      cancelable: true,
    }),
  );
}

it("nests threads and Show more inside collapsible project directories by default", async () => {
  await page.viewport(1400, 900);
  const threads = Array.from({ length: 7 }, (_, index) =>
    threadWithHistory(`nested-${index + 1}`, 1),
  );
  using _environment = installFakeEnvironment(threads);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const folderItem = page.getByTestId("sidebar-project-folder");
  const folderButton = folderItem.getByRole("button", { name: /^render/ });
  await expect.element(folderButton).toHaveAttribute("aria-expanded", "true");

  const firstRow = page.getByTestId("sidebar-row-folder").first();
  await expect.element(firstRow).toBeVisible();
  const showMore = page.getByRole("button", { name: "Show 1 more" });
  await expect.element(showMore).toBeVisible();

  const headerRect = folderButton.element().getBoundingClientRect();
  const threadRect = firstRow.element().getBoundingClientRect();
  const showMoreRect = showMore.element().getBoundingClientRect();
  expect(firstRow.element().closest("li")).toHaveAttribute("data-sidebar-folder-child", "");
  expect(showMore.element().closest("li")).toHaveAttribute("data-sidebar-folder-child", "");
  expect(threadRect.left - headerRect.left).toBe(24);
  expect(showMoreRect.left - headerRect.left).toBe(24);

  folderButton.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(folderButton).toHaveAttribute("aria-expanded", "false");
  await expect.element(folderButton.getByText("7", { exact: true })).toBeVisible();
  await expect.element(firstRow).not.toBeInTheDocument();

  await userEvent.keyboard("{Enter}");
  await expect.element(folderButton).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByTestId("sidebar-row-folder").first()).toBeVisible();
});

it("navigates projects, threads, folder folding, and Show more purely via keybindings", async () => {
  await page.viewport(1400, 900);
  const betaProjectId = ProjectId.make("project-beta");
  const renderThreads = Array.from({ length: 7 }, (_, index) =>
    threadWithHistory(`render-${index + 1}`, 1),
  );
  const betaThreads = [
    { ...threadWithHistory("beta-1", 1), projectId: betaProjectId },
    { ...threadWithHistory("beta-2", 1), projectId: betaProjectId },
  ];
  using _environment = installFakeEnvironment([...renderThreads, ...betaThreads], {
    extraProjects: [
      { id: betaProjectId, title: "beta" },
      { id: ProjectId.make("project-empty"), title: "empty" },
    ],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const renderFolder = page
    .getByTestId("sidebar-project-folder")
    .getByRole("button", { name: /^render/ });
  const betaFolder = page
    .getByTestId("sidebar-project-folder")
    .getByRole("button", { name: /^beta/ });
  await expect.element(renderFolder).toHaveAttribute("aria-expanded", "true");
  await expect.element(betaFolder).toHaveAttribute("aria-expanded", "true");

  // 1. Focus sidebar with mod+alt+s (lands on first folder, beta), then jump to render with mod+alt+arrowdown
  pressModAlt("s");
  await expect.element(betaFolder).toHaveFocus();
  pressModAlt("ArrowDown");
  await expect.element(renderFolder).toHaveFocus();
  // A project without threads has no folder, so a full lap skips it instead of filtering to it.
  pressModAlt("ArrowDown");
  await expect.element(betaFolder).toHaveFocus();
  pressModAlt("ArrowDown");
  await expect.element(renderFolder).toHaveFocus();

  // 2. Toggle focused project folder collapse/expand with mod+alt+f
  pressModAlt("f");
  await expect.element(renderFolder).toHaveAttribute("aria-expanded", "false");
  pressModAlt("f");
  await expect.element(renderFolder).toHaveAttribute("aria-expanded", "true");

  // 3. Toggle Show 1 more / Show less on the focused project with mod+alt+m
  const showMore = page.getByRole("button", { name: "Show 1 more" });
  await expect.element(showMore).toBeVisible();
  pressModAlt("m");
  await expect.element(page.getByRole("button", { name: "Show less" })).toBeVisible();
  await expect.element(page.getByTestId("sidebar-row-folder").nth(8)).toBeVisible();
  pressModAlt("m");
  await expect.element(page.getByRole("button", { name: "Show 1 more" })).toBeVisible();

  // 4. Jump back to beta with mod+alt+arrowup, then test in-tree j / ] / [ / l / h navigation
  pressModAlt("ArrowUp");
  await expect.element(betaFolder).toHaveFocus();
  await userEvent.keyboard("j");
  await expect.element(page.getByTestId("sidebar-row-folder").first()).toHaveFocus();
  await userEvent.keyboard("]");
  await expect.element(renderFolder).toHaveFocus();
  await userEvent.keyboard("[[");
  await expect.element(betaFolder).toHaveFocus();

  page.getByRole("button", { name: "Show 1 more" }).element().focus();
  await userEvent.keyboard("l");
  await expect.element(page.getByRole("button", { name: "Show less" })).toBeVisible();
  await userEvent.keyboard("h");
  await expect.element(page.getByRole("button", { name: "Show 1 more" })).toBeVisible();
  await userEvent.keyboard("h");
  await expect.element(renderFolder).toHaveFocus();
});

it("reorders project folders by dragging their headers, one or a selection at a time", async () => {
  await page.viewport(1400, 900);
  const betaProjectId = ProjectId.make("project-beta");
  const gammaProjectId = ProjectId.make("project-gamma");
  using _environment = installFakeEnvironment(
    [
      threadWithHistory("render-1", 1),
      { ...threadWithHistory("beta-1", 1), projectId: betaProjectId },
      { ...threadWithHistory("gamma-1", 1), projectId: gammaProjectId },
    ],
    {
      extraProjects: [
        { id: betaProjectId, title: "beta" },
        { id: gammaProjectId, title: "gamma" },
      ],
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const folderNames = () =>
    [...document.querySelectorAll<HTMLElement>('[data-testid="sidebar-project-folder"]')].map(
      (folder) => folder.textContent?.match(/render|beta|gamma/)?.[0] ?? "",
    );
  const folder = (name: string) =>
    page
      .getByTestId("sidebar-project-folder")
      .getByRole("button", { name: new RegExp(`^${name}`) });
  await expect.element(folder("render")).toBeVisible();
  await vi.waitFor(() => expect(folderNames()).toHaveLength(3));
  const [first, second, third] = folderNames() as [string, string, string];

  // The list just filled in, and the shift guard drops presses on rows that moved moments ago.
  using _clock = vi.spyOn(performance, "now").mockReturnValue(Number.MAX_SAFE_INTEGER);
  const drag = (name: string, onto: string) => {
    // Rows still sliding from the last reorder would put the drop point on the wrong folder.
    for (const animation of document.getAnimations()) animation.finish();
    const source = folder(name).element();
    const from = source.getBoundingClientRect();
    const to = folder(onto).element().getBoundingClientRect();
    const pointer = (type: string, y: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: from.x + 40,
        clientY: y,
      });
    source.dispatchEvent(pointer("pointerdown", from.y + 10));
    document.dispatchEvent(pointer("pointermove", from.y - 10));
    document.dispatchEvent(pointer("pointermove", to.y + 10));
    document.dispatchEvent(pointer("pointerup", to.y + 10));
    source.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  };

  drag(third, first);
  await vi.waitFor(() => expect(folderNames()).toEqual([third, first, second]));
  expect(getClientSettings().sidebarProjectSortOrder).toBe("manual");
  // The release does not also fold the dragged folder.
  await expect.element(folder(third)).toHaveAttribute("aria-expanded", "true");

  const isMac = /mac/i.test(navigator.platform);
  for (const name of [first, second]) {
    folder(name)
      .element()
      .dispatchEvent(
        new MouseEvent("click", { bubbles: true, detail: 1, metaKey: isMac, ctrlKey: !isMac }),
      );
  }
  await expect.element(folder(first)).toHaveClass(/bg-sidebar-row-selected/);
  await expect.element(folder(second)).toHaveClass(/bg-sidebar-row-selected/);
  drag(second, third);
  await vi.waitFor(() => expect(folderNames()).toEqual([first, second, third]));
});

// Runs last: opening a thread route leaves state that later renders in this file pick up.
it("hides the open thread with its closed folder and still steps threads from it", async () => {
  await page.viewport(1400, 900);
  const betaProjectId = ProjectId.make("project-beta");
  using _environment = installFakeEnvironment(
    [
      threadWithHistory("render-1", 1),
      { ...threadWithHistory("beta-1", 1), projectId: betaProjectId },
      { ...threadWithHistory("beta-2", 1), projectId: betaProjectId },
    ],
    { extraProjects: [{ id: betaProjectId, title: "beta" }] },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: ["/environment-render/render-1"] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const renderFolder = page
    .getByTestId("sidebar-project-folder")
    .getByRole("button", { name: /^render/ });
  const openRow = page.getByTestId("sidebar-row-folder").filter({ hasText: "render-1" });
  await expect.element(openRow).toBeVisible();
  renderFolder.element().focus();
  pressModAlt("f");
  await expect.element(renderFolder).toHaveAttribute("aria-expanded", "false");
  await expect.element(openRow).not.toBeInTheDocument();

  const isMac = /mac/i.test(navigator.platform);
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "ArrowUp",
      code: "ArrowUp",
      shiftKey: true,
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
      cancelable: true,
    }),
  );
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toMatch(/^\/environment-render\/beta-/),
  );
});
