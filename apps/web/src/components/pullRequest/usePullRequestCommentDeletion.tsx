import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PullRequestComment,
  PullRequestDetailView,
  PullRequestRef,
} from "@t3tools/contracts/pullRequest";
import { useGT } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import { readLocalApi } from "~/localApi";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

type Comment = Pick<PullRequestComment, "id" | "kind" | "body" | "author">;

export function isOwnComment(detail: PullRequestDetailView, comment: Pick<Comment, "author">) {
  return !!detail.viewer && detail.viewer.toLowerCase() === comment.author?.login.toLowerCase();
}

export function usePullRequestCommentDeletion({
  detail,
  environmentId,
  reference,
  onRefresh,
}: {
  detail: PullRequestDetailView;
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  onRefresh: () => void;
}) {
  const gt = useGT();
  const permitted = useAtomValue(
    pullRequestEnvironment.deleteComment.permissionAtom(environmentId),
  );
  const remove = useAtomCommand(pullRequestEnvironment.deleteComment, { reportFailure: false });
  const [pending, setPending] = useState(false);

  const confirmDelete = async (comment: Comment, onDeleted?: () => void) => {
    if (pending || comment.kind === "review") return;
    const confirmed = await readLocalApi()?.dialogs.confirm(
      [
        gt`Delete this comment from GitHub? This cannot be undone.`,
        `“${comment.body.replace(/\s+/gu, " ").trim().slice(0, 240)}”`,
      ].join("\n\n"),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setPending(true);
    const result = await remove({
      environmentId,
      input: { ...reference, commentId: comment.id, kind: comment.kind },
    });
    setPending(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not delete the comment` });
      return;
    }
    onDeleted?.();
    onRefresh();
  };

  return (comment: Comment, onDeleted?: () => void) => {
    if (
      !permitted ||
      !detail.capabilities.deleteComment ||
      comment.kind === "review" ||
      !isOwnComment(detail, comment)
    )
      return null;
    const label = gt`Delete comment`;
    return (
      <SharedTooltipTrigger
        label={label}
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={label}
            disabled={pending}
            onClick={() => void confirmDelete(comment, onDeleted)}
          />
        }
      >
        <Trash2Icon aria-hidden className="size-3.5" />
      </SharedTooltipTrigger>
    );
  };
}
