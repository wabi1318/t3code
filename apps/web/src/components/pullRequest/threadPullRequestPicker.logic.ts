import { pipe } from "effect/Function";
import type {
  PullRequestState,
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  legacyThreadPullRequestKey,
  pullRequestListLines,
  resolveThreadCurrentPullRequestLink,
  resolveThreadPullRequestChains,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "@t3tools/client-runtime/thread-pull-requests";

export interface ThreadOpenPullRequestOption {
  readonly key: string;
  readonly number: number;
  readonly title: string | null;
  readonly repository: string | null;
  readonly url: string;
  readonly state: PullRequestState | null;
  readonly isDraft: boolean;
  readonly source: ThreadPullRequestLink["source"] | "branch" | null;
  readonly isCurrent: boolean;
}

export interface ThreadBranchPullRequestSummary {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: PullRequestState;
  readonly isDraft?: boolean | undefined;
}

function normalizeUrlKey(url: string): string {
  return url.trim().toLowerCase().replace(/\/+$/, "");
}

function resolveBranchSummaryIdentity(pr: ThreadBranchPullRequestSummary): {
  readonly key: string;
  readonly repository: string | null;
} {
  const parsed = sourceControlClients.parseChangeRequestUrl(pr.url)?.link;
  if (parsed) {
    return {
      key: threadPullRequestKeyOf(parsed),
      repository: parsed.repository,
    };
  }
  return {
    key: normalizeUrlKey(pr.url),
    repository: null,
  };
}

export function resolveThreadPullRequestsToOpen(input: {
  readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly linkedPullRequest?: ThreadLinkedPullRequest | null | undefined;
  readonly branchPullRequest?: ThreadLinkedPullRequest | null | undefined;
  readonly gitStatusPr?: ThreadBranchPullRequestSummary | null | undefined;
}): ReadonlyArray<ThreadOpenPullRequestOption> {
  const allLinks = input.pullRequests ?? [];
  const dismissedKeys = new Set(
    allLinks
      .filter((link) => link.source === "stack-dismissed")
      .map((link) => threadPullRequestKeyOf(link)),
  );
  const dismissedUrls = new Set(
    allLinks
      .filter((link) => link.source === "stack-dismissed")
      .map((link) => normalizeUrlKey(link.url)),
  );

  const gitStatusPr = input.gitStatusPr ?? null;
  const gitStatusIdentity = gitStatusPr ? resolveBranchSummaryIdentity(gitStatusPr) : null;
  const gitStatusUrlKey = gitStatusPr ? normalizeUrlKey(gitStatusPr.url) : null;
  const matchesGitStatusPr = (key: string, url: string) =>
    gitStatusPr !== null &&
    (gitStatusIdentity?.key === key || gitStatusUrlKey === normalizeUrlKey(url));

  const visible = visibleThreadPullRequests(allLinks);
  const currentLink = resolveThreadCurrentPullRequestLink(visible);
  const currentKey = currentLink ? threadPullRequestKeyOf(currentLink) : null;
  const orderedLinks = pipe(visible, resolveThreadPullRequestChains, pullRequestListLines).map(
    (line) => line.link,
  );
  const sortedLinks =
    currentLink === null
      ? orderedLinks
      : [
          currentLink,
          ...orderedLinks.filter((link) => threadPullRequestKeyOf(link) !== currentKey),
        ];

  const options: ThreadOpenPullRequestOption[] = [];
  const seenKeys = new Set<string>();
  const seenUrls = new Set<string>();

  for (const link of sortedLinks) {
    const key = threadPullRequestKeyOf(link);
    const urlKey = normalizeUrlKey(link.url);
    if (seenKeys.has(key) || seenUrls.has(urlKey)) continue;
    seenKeys.add(key);
    seenUrls.add(urlKey);
    const matchedBranchPr = matchesGitStatusPr(key, link.url) ? gitStatusPr : null;
    options.push({
      key,
      number: link.number,
      title: link.snapshot?.title ?? matchedBranchPr?.title ?? null,
      repository: link.repository,
      url: link.url,
      state: link.snapshot?.state ?? matchedBranchPr?.state ?? null,
      isDraft: link.snapshot?.isDraft ?? matchedBranchPr?.isDraft ?? false,
      source: link.source,
      isCurrent: key === currentKey,
    });
  }

  const addLegacyLink = (
    linked: ThreadLinkedPullRequest | null | undefined,
    source: "branch" | null,
  ) => {
    if (!linked) return;
    const key = threadPullRequestKeyOf(legacyThreadPullRequestKey(linked));
    const urlKey = normalizeUrlKey(linked.url);
    if (
      seenKeys.has(key) ||
      seenUrls.has(urlKey) ||
      dismissedKeys.has(key) ||
      dismissedUrls.has(urlKey)
    ) {
      return;
    }
    seenKeys.add(key);
    seenUrls.add(urlKey);
    const matchedBranchPr = matchesGitStatusPr(key, linked.url) ? gitStatusPr : null;
    options.push({
      key,
      number: linked.number,
      title: matchedBranchPr?.title ?? null,
      repository: linked.repository,
      url: linked.url,
      state: matchedBranchPr?.state ?? null,
      isDraft: matchedBranchPr?.isDraft ?? false,
      source,
      isCurrent: options.length === 0,
    });
  };

  addLegacyLink(input.linkedPullRequest, null);
  addLegacyLink(input.branchPullRequest, "branch");

  if (
    gitStatusPr &&
    gitStatusIdentity &&
    gitStatusUrlKey &&
    !seenKeys.has(gitStatusIdentity.key) &&
    !seenUrls.has(gitStatusUrlKey) &&
    !dismissedKeys.has(gitStatusIdentity.key) &&
    !dismissedUrls.has(gitStatusUrlKey)
  ) {
    seenKeys.add(gitStatusIdentity.key);
    seenUrls.add(gitStatusUrlKey);
    options.push({
      key: gitStatusIdentity.key,
      number: gitStatusPr.number,
      title: gitStatusPr.title,
      repository: gitStatusIdentity.repository,
      url: gitStatusPr.url,
      state: gitStatusPr.state,
      isDraft: gitStatusPr.isDraft ?? false,
      source: "branch",
      isCurrent: options.length === 0,
    });
  }

  return options;
}
