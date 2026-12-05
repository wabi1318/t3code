import { describe, expect, it } from "vite-plus/test";

import { createBoardDrafts } from "./boardDrafts";

describe("createBoardDrafts", () => {
  it("keeps the project a text was started for until the text is cleared", () => {
    const drafts = createBoardDrafts();
    expect(drafts.read("constructor")).toMatchObject({ text: "", projectKey: null });
    drafts.type("group", "project-a", "Hel");
    drafts.type("group", "project-b", "Hello");
    expect(drafts.read("group")).toMatchObject({ text: "Hello", projectKey: "project-a" });

    drafts.type("group", "project-b", "");
    drafts.type("group", "project-b", "Hi");
    expect(drafts.read("group")).toMatchObject({ text: "Hi", projectKey: "project-b" });
  });

  it("sends once, and keeps the text when the send fails", async () => {
    const drafts = createBoardDrafts();
    drafts.type("group", "project-a", "Hello");
    const sends: string[] = [];
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const send = (text: string) => {
      sends.push(text);
      return promise;
    };
    const first = drafts.submit("group", send);
    await drafts.submit("group", send);
    resolve(false);
    await first;
    expect(sends).toEqual(["Hello"]);
    expect(drafts.read("group")).toMatchObject({ text: "Hello", submitting: false });

    await drafts.submit("group", () => Promise.resolve(true));
    expect(drafts.read("group")).toMatchObject({ text: "", projectKey: null });
  });

  it("keeps text typed while an earlier text was being sent", async () => {
    const drafts = createBoardDrafts();
    drafts.type("group", "project-a", "First");
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const submitted = drafts.submit("group", () => promise);
    drafts.type("group", "project-a", "Second");
    resolve(true);
    await submitted;
    expect(drafts.read("group")).toMatchObject({ text: "Second", submitting: false });
  });

  it("keeps the same text typed again while it was being sent", async () => {
    const drafts = createBoardDrafts();
    drafts.type("group", "project-a", "Hello");
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const submitted = drafts.submit("group", () => promise);
    drafts.type("group", "project-a", "");
    drafts.type("group", "project-b", "Hello");
    resolve(true);
    await submitted;
    expect(drafts.read("group")).toMatchObject({ text: "Hello", projectKey: "project-b" });
  });
});
