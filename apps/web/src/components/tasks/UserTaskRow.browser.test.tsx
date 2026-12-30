import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type UserTask, UserTaskId } from "@t3tools/contracts/userTask";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { type UserTaskEdit, UserTaskRow } from "./UserTaskRow";

function Harness(props: { readonly save: (edit: UserTaskEdit) => boolean }) {
  const [expanded, setExpanded] = useState(true);
  const [task, setTask] = useState<UserTask>({
    id: UserTaskId.make("docs"),
    title: "Write docs",
    status: "todo",
    priority: "normal",
    note: "Old",
  });
  return (
    <TooltipProvider>
      <UserTaskRow
        environmentId={EnvironmentId.make("laptop")}
        task={task}
        canEdit
        expanded={expanded}
        onExpandedChange={setExpanded}
        onEdit={async (edit) => {
          const saved = props.save(edit);
          if (saved) setTask({ ...task, ...edit });
          return saved;
        }}
        onRemove={() => {}}
      />
      {/* Leaves focus in the field, which then goes away without a blur. */}
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setExpanded(false)}
      >
        Close
      </button>
    </TooltipProvider>
  );
}

it("keeps a note whose save failed, and saves it when the row closes around the field", async () => {
  const save = vi.fn((_edit: UserTaskEdit) => true).mockReturnValueOnce(false);
  await using screen = await render(<Harness save={save} />);
  const note = screen.getByRole("textbox", { name: "Note" });
  await userEvent.fill(note, "First\nSecond");
  await userEvent.tab();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  await expect.element(note).toHaveValue("First\nSecond");

  await userEvent.click(note);
  await userEvent.click(screen.getByRole("button", { name: "Close" }));
  await expect.element(screen.getByText("First")).toBeVisible();
  expect(save.mock.calls).toEqual([[{ note: "First\nSecond" }], [{ note: "First\nSecond" }]]);
});
