import { describe, expect, it } from "vite-plus/test";

import type { ComposerThreadDraftState } from "../../composerDraftStore";
import { resolveLaterNoteDraftState } from "./useStartLaterNote";

function draft(overrides: Partial<ComposerThreadDraftState> = {}): ComposerThreadDraftState {
  return {
    prompt: "",
    images: [],
    files: [],
    nonPersistedImageIds: [],
    persistedAttachments: [],
    terminalContexts: [],
    previewAnnotations: [],
    reviewComments: [],
    threadContexts: [],
    environmentContexts: [],
    replyTo: null,
    modelSelectionByProvider: {},
    activeProvider: null,
    runtimeMode: null,
    interactionMode: null,
    ...overrides,
  };
}

describe("resolveLaterNoteDraftState", () => {
  it("treats a missing or empty draft as no draft", () => {
    expect(resolveLaterNoteDraftState(null, "Add a license")).toBe("none");
    expect(resolveLaterNoteDraftState(draft(), "Add a license")).toBe("none");
  });

  it("recognizes the saved note, ignoring surrounding whitespace", () => {
    expect(
      resolveLaterNoteDraftState(draft({ prompt: " Add a license \n" }), "Add a license"),
    ).toBe("note");
  });

  it("treats changed text or extra content as an edit", () => {
    expect(
      resolveLaterNoteDraftState(draft({ prompt: "Add a license and tests" }), "Add a license"),
    ).toBe("edited");
    expect(
      resolveLaterNoteDraftState(
        draft({
          prompt: "Add a license",
          files: [
            {
              type: "file",
              id: "file-1",
              name: "notes.txt",
              mimeType: "text/plain",
              sizeBytes: 1,
              file: null,
            },
          ],
        }),
        "Add a license",
      ),
    ).toBe("edited");
  });

  it.each([
    { name: "model", overrides: { modelSelectionExplicit: true } },
    { name: "runtime mode", overrides: { runtimeMode: "full-access" as const } },
    { name: "interaction mode", overrides: { interactionMode: "plan" as const } },
  ])("treats a $name change alone as an edit", ({ overrides }) => {
    expect(
      resolveLaterNoteDraftState(draft({ prompt: "Add a license", ...overrides }), "Add a license"),
    ).toBe("edited");
  });

  it("treats a cleared note with only a setting change as an edit", () => {
    expect(
      resolveLaterNoteDraftState(draft({ modelSelectionExplicit: true }), "Add a license"),
    ).toBe("edited");
  });
});
