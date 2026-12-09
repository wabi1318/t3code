import {
  ProjectId,
  type ThreadLinkedPullRequest,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveThreadPullRequestsToOpen } from "./threadPullRequestPicker.logic";

function makeLink(
  overrides: Partial<ThreadPullRequestLink> & Pick<ThreadPullRequestLink, "number">,
): ThreadPullRequestLink {
  const repository = overrides.repository ?? "acme/repo";
  return {
    host: "github.com",
    repository,
    url: `https://github.com/${repository}/pull/${overrides.number}`,
    source: "created",
    linkedAt: "2026-04-01T00:00:00.000Z",
    snapshot: {
      title: `PR #${overrides.number}`,
      state: "open",
      isDraft: false,
      headBranch: `feat/pr-${overrides.number}`,
      baseBranch: "main",
      updatedAt: "2026-04-01T00:00:00.000Z",
      syncedAt: "2026-04-01T00:00:00.000Z",
    },
    stack: null,
    ...overrides,
  };
}

describe("resolveThreadPullRequestsToOpen", () => {
  it("orders the current PR first and deduplicates legacy and branch PR summaries", () => {
    const older = makeLink({
      number: 10,
      linkedAt: "2026-04-01T00:00:00.000Z",
      snapshot: {
        title: "First PR",
        state: "merged",
        isDraft: false,
        headBranch: "feat/one",
        baseBranch: "main",
        updatedAt: "2026-04-01T00:00:00.000Z",
        syncedAt: "2026-04-01T00:00:00.000Z",
      },
    });
    const active = makeLink({
      number: 12,
      linkedAt: "2026-04-02T00:00:00.000Z",
      snapshot: null,
    });
    const linkedPullRequest: ThreadLinkedPullRequest = {
      projectId: ProjectId.make("project-1"),
      repository: "acme/repo",
      number: 12,
      url: "https://github.com/acme/repo/pull/12",
    };

    const resolved = resolveThreadPullRequestsToOpen({
      pullRequests: [older, active],
      linkedPullRequest,
      gitStatusPr: {
        number: 12,
        title: "Live branch PR title",
        url: "https://github.com/acme/repo/pull/12",
        state: "open",
        isDraft: true,
      },
    });

    expect(
      resolved.map((pr) => ({
        number: pr.number,
        title: pr.title,
        isDraft: pr.isDraft,
        isCurrent: pr.isCurrent,
      })),
    ).toEqual([
      { number: 12, title: "Live branch PR title", isDraft: true, isCurrent: true },
      { number: 10, title: "First PR", isDraft: false, isCurrent: false },
    ]);
  });

  it("falls back to branch git status PR when pullRequests is empty and excludes dismissed stack links", () => {
    const dismissed = makeLink({
      number: 20,
      source: "stack-dismissed",
    });

    expect(
      resolveThreadPullRequestsToOpen({
        pullRequests: [dismissed],
        gitStatusPr: {
          number: 20,
          title: "Dismissed PR",
          url: "https://github.com/acme/repo/pull/20",
          state: "open",
        },
      }),
    ).toEqual([]);

    const fallback = resolveThreadPullRequestsToOpen({
      pullRequests: [],
      gitStatusPr: {
        number: 21,
        title: "Branch-only PR",
        url: "https://github.com/acme/repo/pull/21",
        state: "open",
      },
    });

    expect(fallback).toHaveLength(1);
    expect(fallback[0]).toMatchObject({
      number: 21,
      title: "Branch-only PR",
      repository: "acme/repo",
      url: "https://github.com/acme/repo/pull/21",
      state: "open",
      isCurrent: true,
    });
  });
});
