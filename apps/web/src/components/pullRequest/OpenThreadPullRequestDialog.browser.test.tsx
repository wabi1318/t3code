import { RegistryContext } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const openExternalMock = vi.fn<(url: string) => Promise<void>>(async () => undefined);

vi.mock(import("~/localApi"), () => ({
  readLocalApi: () =>
    ({
      shell: {
        openExternal: openExternalMock,
      },
    }) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { act, render } from "../../../test/render";
import {
  closeOpenThreadPullRequestDialog,
  OpenThreadPullRequestDialogHost,
  triggerOpenThreadPullRequests,
} from "./OpenThreadPullRequestDialog";
import type { ThreadOpenPullRequestOption } from "./threadPullRequestPicker.logic";

function setup() {
  openExternalMock.mockReset();
  openExternalMock.mockResolvedValue(undefined);
  closeOpenThreadPullRequestDialog();
}

const PR_ONE: ThreadOpenPullRequestOption = {
  key: "github.com/acme/repo#10",
  number: 10,
  title: "First pull request",
  repository: "acme/repo",
  url: "https://github.com/acme/repo/pull/10",
  state: "open",
  isDraft: false,
  source: "created",
  isCurrent: true,
};

const PR_TWO: ThreadOpenPullRequestOption = {
  key: "github.com/acme/repo#11",
  number: 11,
  title: "Second pull request",
  repository: "acme/repo",
  url: "https://github.com/acme/repo/pull/11",
  state: "merged",
  isDraft: false,
  source: "created",
  isCurrent: false,
};

it("opens a single thread PR directly without showing the picker dialog", async () => {
  setup();
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <OpenThreadPullRequestDialogHost />
    </RegistryContext.Provider>,
  );

  const outcome = triggerOpenThreadPullRequests({
    threadKey: "env:thread-1",
    pullRequests: [PR_ONE],
  });

  expect(outcome).toBe("opened");
  expect(openExternalMock).toHaveBeenCalledExactlyOnceWith(PR_ONE.url);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("shows a selection modal for multiple PRs and opens the chosen one with keyboard navigation", async () => {
  setup();
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <OpenThreadPullRequestDialogHost />
    </RegistryContext.Provider>,
  );

  await act(() => {
    const outcome = triggerOpenThreadPullRequests({
      threadKey: "env:thread-1",
      pullRequests: [PR_ONE, PR_TWO],
    });
    expect(outcome).toBe("picker");
  });

  const firstOption = page.getByRole("button", { name: /#10.*First pull request/i });
  const secondOption = page.getByRole("button", { name: /#11.*Second pull request/i });
  await expect.element(firstOption).toHaveFocus();

  await userEvent.keyboard("{ArrowDown}");
  await expect.element(secondOption).toHaveFocus();

  await userEvent.keyboard("{Enter}");
  expect(openExternalMock).toHaveBeenCalledExactlyOnceWith(PR_TWO.url);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});
