import { describe, expect, it } from "vite-plus/test";
import { keepsEmptyProjectFolder } from "./homeProjectScopes.ts";

describe("keepsEmptyProjectFolder", () => {
  it("keeps an empty folder for a pinned open project, or any project while filtering", () => {
    expect(keepsEmptyProjectFolder({ pinned: true, archived: false }, false)).toBe(true);
    expect(keepsEmptyProjectFolder({ pinned: false, archived: false }, false)).toBe(false);
    expect(keepsEmptyProjectFolder({ pinned: true, archived: true }, false)).toBe(false);
    expect(keepsEmptyProjectFolder({ pinned: false, archived: true }, true)).toBe(true);
  });
});
