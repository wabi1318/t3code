import { UserTaskId } from "@t3tools/contracts/userTask";
import { describe, expect, it } from "vite-plus/test";

import { dropTarget } from "./tasks.logic";

const ids = (names: string) => [...names].map((name) => UserTaskId.make(name));

describe("dropTarget", () => {
  it.each([
    { name: "moves down", all: "abcd", shown: "abcd", moved: "a", to: 2, before: "d" },
    { name: "moves up", all: "abcd", shown: "abcd", moved: "d", to: 1, before: "b" },
    { name: "moves last", all: "abcd", shown: "abcd", moved: "a", to: 3, before: null },
    { name: "keeps hidden tasks below", all: "aXbY", shown: "ab", moved: "a", to: 1, before: "Y" },
    { name: "passes hidden tasks above", all: "XaYb", shown: "ab", moved: "b", to: 0, before: "a" },
  ])("$name", ({ all, shown, moved, to, before }) => {
    expect(dropTarget(ids(all), ids(shown), UserTaskId.make(moved), to)).toBe(before);
  });
});
