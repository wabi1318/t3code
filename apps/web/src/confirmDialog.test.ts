import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  completeConfirmDialogClose,
  readConfirmDialogState,
  requestConfirmDialog,
  resetConfirmDialogForTests,
  respondToConfirmDialog,
  subscribeConfirmDialogHost,
} from "./confirmDialog";

const mountHost = () => subscribeConfirmDialogHost(() => {});

function requireConfirmation(confirmation: Promise<boolean> | undefined): Promise<boolean> {
  if (!confirmation) {
    throw new Error("Expected a registered confirmation host.");
  }
  return confirmation;
}

describe("confirm dialog coordinator", () => {
  beforeEach(() => {
    resetConfirmDialogForTests();
  });

  it("serializes concurrent confirmations", async () => {
    const unregister = mountHost();
    const first = requireConfirmation(requestConfirmDialog("Delete the project?"));
    const second = requireConfirmation(
      requestConfirmDialog("Delete the worktree too?", { initialFocus: "confirm" }),
    );

    respondToConfirmDialog(false);
    await expect(first).resolves.toBe(false);
    expect(readConfirmDialogState()).toEqual({
      status: "closing",
      message: "Delete the project?",
      variant: "default",
      initialFocus: "cancel",
    });

    completeConfirmDialogClose();
    expect(readConfirmDialogState()).toEqual({
      status: "confirming",
      message: "Delete the worktree too?",
      variant: "default",
      initialFocus: "confirm",
    });

    respondToConfirmDialog(true);
    await expect(second).resolves.toBe(true);
    completeConfirmDialogClose();
    expect(readConfirmDialogState()).toEqual({ status: "idle" });
    unregister();
  });

  it.each(["cancel", "confirm"] as const)(
    "keeps a destructive confirmation on the requested focus: %s",
    async (initialFocus) => {
      using stack = new DisposableStack();
      stack.defer(mountHost());
      const confirmation = requireConfirmation(
        requestConfirmDialog("Delete the project?", { variant: "destructive", initialFocus }),
      );
      expect(readConfirmDialogState()).toMatchObject({ initialFocus });
      respondToConfirmDialog(initialFocus === "confirm");
      await expect(confirmation).resolves.toBe(initialFocus === "confirm");
    },
  );

  it("focuses Cancel when a destructive confirmation does not choose a button", async () => {
    using stack = new DisposableStack();
    stack.defer(mountHost());
    const confirmation = requireConfirmation(
      requestConfirmDialog("Delete the project?", { variant: "destructive" }),
    );
    expect(readConfirmDialogState()).toMatchObject({ initialFocus: "cancel" });
    respondToConfirmDialog(false);
    await expect(confirmation).resolves.toBe(false);
  });
});
