import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS, ProjectId } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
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

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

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
    extraProjects: [{ id: betaProjectId, title: "beta" }],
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
