import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";

import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import {
  BOARD_NOTE_MAX_LENGTH,
  type BoardStartProject,
  type BoardStartTarget,
} from "./board.logic";
import { boardNoteDrafts } from "./boardDrafts";

/** Writes a thought down as a thread set aside for later, without starting any work. */
export function BoardNoteInput(props: {
  /** Where the note would be kept, with the project under the name the board shows. */
  readonly target: BoardStartTarget<BoardStartProject>;
  /** Which draft the box holds; null while the board points at no project. */
  readonly draftKey: string | null;
  /** Resolves true once the note is saved, which clears the box. */
  readonly onSave: (text: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const { target, draftKey } = props;
  const { text, submitting } = boardNoteDrafts.useDraft(draftKey);
  const targetProject = "project" in target ? target.project : null;
  const canSave = target._tag === "ready" && draftKey !== null && text.trim() !== "" && !submitting;
  const save = () => {
    if (draftKey !== null && canSave) void boardNoteDrafts.submit(draftKey, props.onSave);
  };

  return (
    <div className="flex shrink-0 flex-col gap-1 px-2 pb-2">
      <InputGroup>
        <InputGroupInput
          value={text}
          maxLength={BOARD_NOTE_MAX_LENGTH}
          // With no project to type for, only text that has to be cleared can be edited.
          disabled={draftKey === null || (targetProject === null && text === "")}
          // Read-only, not disabled, so the box keeps focus for the next thought.
          readOnly={submitting}
          aria-busy={submitting}
          placeholder={gt`Jot down a thought…`}
          aria-label={gt`Note for later`}
          onChange={(event) => {
            if (draftKey === null) return;
            boardNoteDrafts.type(draftKey, targetProject?.key ?? null, event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            // Some browsers report the Enter that confirms an IME candidate as key code 229.
            const composing = event.nativeEvent.isComposing || event.keyCode === 229;
            if (event.key !== "Enter" || composing) return;
            event.preventDefault();
            save();
          }}
        />
        <InputGroupAddon align="inline-end">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Save note for later`}
            disabled={!canSave}
            onClick={save}
          >
            <PlusIcon />
          </Button>
        </InputGroupAddon>
      </InputGroup>
      <p className="px-1 text-xs text-muted-foreground">
        {text.length >= BOARD_NOTE_MAX_LENGTH
          ? gt`A note holds up to ${{ limit: BOARD_NOTE_MAX_LENGTH }} characters.`
          : target._tag === "no-project"
            ? gt`Add a project to save notes for later.`
            : target._tag === "unavailable"
              ? gt`This project cannot take new threads here.`
              : target._tag === "forbidden"
                ? gt`You cannot start threads in ${{ project: target.project.label }}.`
                : target._tag === "offline"
                  ? gt`${{ project: target.project.label }} is not connected right now.`
                  : gt`Kept in ${{ project: target.project.label }}. Nothing runs until you send it.`}
      </p>
    </div>
  );
}
