import type { PullRequestState } from "@t3tools/contracts/pullRequest";
import type {
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
} from "@t3tools/contracts/threadPullRequest";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  isThreadPullRequestDismissed,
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

  const gitStatusPr = input.gitStatusPr ?? null;
  const gitStatusIdentity = gitStatusPr ? resolveBranchSummaryIdentity(gitStatusPr) : null;
  const gitStatusUrlKey = gitStatusPr ? normalizeUrlKey(gitStatusPr.url) : null;
  const matchesGitStatusPr = (key: string, url: string) =>
    gitStatusPr !== null &&
    (gitStatusIdentity?.key === key || gitStatusUrlKey === normalizeUrlKey(url));

  const visible = visibleThreadPullRequests(allLinks);
  const currentLink = resolveThreadCurrentPullRequestLink(visible);
  const currentKey = currentLink ? threadPullRequestKeyOf(currentLink) : null;
  const orderedLinks = pullRequestListLines(resolveThreadPullRequestChains(visible)).map(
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
    });
  }

  const addLegacyLink = (linked: ThreadLinkedPullRequest | null | undefined) => {
    if (!linked) return;
    const key = threadPullRequestKeyOf(legacyThreadPullRequestKey(linked));
    const urlKey = normalizeUrlKey(linked.url);
    if (
      seenKeys.has(key) ||
      seenUrls.has(urlKey) ||
      isThreadPullRequestDismissed(allLinks, linked.url)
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
    });
  };

  addLegacyLink(input.linkedPullRequest);
  addLegacyLink(input.branchPullRequest);

  if (
    gitStatusPr &&
    gitStatusIdentity &&
    gitStatusUrlKey &&
    !seenKeys.has(gitStatusIdentity.key) &&
    !seenUrls.has(gitStatusUrlKey) &&
    !isThreadPullRequestDismissed(allLinks, gitStatusPr.url)
  ) {
    options.push({
      key: gitStatusIdentity.key,
      number: gitStatusPr.number,
      title: gitStatusPr.title,
      repository: gitStatusIdentity.repository,
      url: gitStatusPr.url,
      state: gitStatusPr.state,
      isDraft: gitStatusPr.isDraft ?? false,
    });
  }

  return options;
}
