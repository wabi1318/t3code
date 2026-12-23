import { expect } from "e2e";
import { test, WEB } from "./t3.ts";

test("Follow a replayed turn in the timeline", WEB, async ({ t3, screen, app }) => {
  await t3.project("demo");
  await t3.open();
  await screen.getByRole("textbox").fill("Trace this turn");
  await screen.getByRole("textbox").press("Enter");
  await expect(screen.getByText("This turn is a replay.", { exact: false })).toBeVisible();
  await screen.getByRole("button", "Toggle right panel").tap();
  await app.screenshot("surface-list");
  await screen.getByRole("button", /^Timeline\b/).tap();
  await expect(screen.getByRole("tab", "Task tree")).toBeVisible();
  await expect(screen.getByRole("tab", "Graph")).toBeHidden();
  await expect(screen.getByRole("tab", /Reports/)).toBeHidden();
  await app.screenshot("task-tree");
  await screen.getByRole("tab", "Metrics").tap();
  await expect(screen.getByRole("combobox", "Metrics")).toBeVisible();
  await app.screenshot("metrics");
});
