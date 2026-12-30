import { SOURCE_CONTROL_MEDIA_ASSET } from "@t3tools/contracts/assets";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, LinkIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { PullRequestFileSource } from "~/rightPanelStore";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";
import { ChatMarkdownAssetImage } from "../chat/ChatMarkdownMedia";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import { FileSurfaceLoading, FileSurfaceFailure } from "./fileSurfaceChrome";
import ReadOnlySourcePreview from "./ReadOnlySourcePreview";

export default function PullRequestFilePanel({
  source,
  threadRef,
}: {
  source: PullRequestFileSource;
  threadRef?: ScopedThreadRef;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const openLink = useOpenLink(threadRef);
  const { environmentId, input, image, url } = source;
  const deleted = input.changeType === "deleted";
  const path = deleted ? input.oldPath : input.newPath;
  const read = useStableCallback(
    useAtomCommand(pullRequestEnvironment.diffFileContents, { reportFailure: false }),
  );
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    source: PullRequestFileSource;
    attempt: number;
    text: string | null;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the PR revision independently of the checked-out workspace
  useEffect(() => {
    if (image) return;
    const controller = new AbortController();
    const { signal } = controller;
    void read({ environmentId, input }, { signal }).then((reply) => {
      if (signal.aborted) return;
      const text =
        reply._tag === "Failure"
          ? null
          : deleted
            ? reply.value.oldContents
            : reply.value.newContents;
      setResult({ source, attempt, text });
    });
    return () => controller.abort();
  }, [attempt, deleted, environmentId, image, input, read, source]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-background">
      <div className="flex min-h-10 items-center gap-2 border-b px-3 text-xs">
        <span className="shrink-0 text-muted-foreground">
          #{input.number}
          {input.commit ? ` · ${input.commit.slice(0, 7)}` : null}
        </span>
        <SharedTooltipTrigger
          label={path}
          render={<span className="min-w-0 flex-1 truncate text-left font-mono" dir="rtl" />}
        >
          <bdi>{path}</bdi>
        </SharedTooltipTrigger>
        {url ? (
          <>
            <MessageCopyButton
              text={url}
              label={gt`Copy link`}
              icon={LinkIcon}
              size="icon-xs"
              variant="ghost"
            />
            <Button
              size="xs"
              variant="ghost-muted"
              render={<a href={url} target="_blank" rel="noopener noreferrer" />}
              onClick={(event) => {
                event.preventDefault();
                void openLink(url, { event }).catch(console.error);
              }}
            >
              <ExternalLinkIcon className="size-3.5" />
              {resolve(msg("Open GitHub"))}
            </Button>
          </>
        ) : null}
      </div>
      {image ? (
        <div className="flex min-h-0 justify-center overflow-auto scrollbar-gutter-both p-3">
          <ChatMarkdownAssetImage
            environmentId={environmentId}
            resource={{
              _tag: SOURCE_CONTROL_MEDIA_ASSET,
              cwd: image.cwd,
              url: image.url,
              repository: input.repository,
            }}
            alt={path}
          />
        </div>
      ) : result?.source !== source || result.attempt !== attempt ? (
        <FileSurfaceLoading />
      ) : result.text === null ? (
        <FileSurfaceFailure
          message={resolve(msg("Could not open file"))}
          onRetry={() => {
            setAttempt((value) => value + 1);
          }}
        />
      ) : (
        <ReadOnlySourcePreview name={path} text={result.text} />
      )}
    </div>
  );
}
