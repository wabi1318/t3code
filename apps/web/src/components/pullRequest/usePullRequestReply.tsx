import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PullRequestComment,
  PullRequestDetailView,
  PullRequestRef,
} from "@t3tools/contracts/pullRequest";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, T, useGT, useMessages } from "gt-react";
import { ReplyIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { PullRequestMarkdownEditor } from "./PullRequestMarkdownEditor";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";

export type ReplyButtonFor = (
  comment: PullRequestComment,
  threadId: string | undefined,
) => ReactNode;

interface ReplyTarget {
  scope: string;
  comment: PullRequestComment;
  threadId: string;
  draft: string;
}

// Closing the dialog keeps the text, like the reply box in the Code tab.
const unsentReplies = new Map<string, string>();
const unsentReplyKey = (scope: string, threadId: string) => JSON.stringify([scope, threadId]);

// The dialog belongs to the tab so virtualizing a timeline row cannot drop a draft.
export function usePullRequestReply({
  detail,
  environmentId,
  reference,
  threadRef,
  onRefresh,
}: {
  detail: PullRequestDetailView;
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  threadRef: ScopedThreadRef | null;
  onRefresh: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [target, setTarget] = useState<ReplyTarget | null>(null);
  const [sending, setSending] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const scope = JSON.stringify([environmentId, reference.projectId, detail.url]);
  const permitted = useAtomValue(
    pullRequestEnvironment.replyToThread.permissionAtom(environmentId),
  );
  const canReply =
    permitted && detail.viewerPermissions.comment && detail.capabilities.review.reply;
  const reply = useAtomCommand(pullRequestEnvironment.replyToThread, { reportFailure: false });

  const replyButtonFor: ReplyButtonFor = (comment, threadId) =>
    canReply && threadId !== undefined ? (
      <Button
        size="xs"
        variant="ghost"
        onClick={() => {
          const draft = unsentReplies.get(unsentReplyKey(scope, threadId)) ?? "";
          setTarget({ scope, comment, threadId, draft });
        }}
      >
        <ReplyIcon className="size-3.5" />
        <T context="verb, button">Reply</T>
      </Button>
    ) : null;

  if (target !== null && target.scope !== scope) setTarget(null);
  if (target?.scope !== scope || !canReply) {
    return { replyButtonFor, replyDialog: null };
  }

  const { comment, threadId, draft } = target;
  const draftKey = unsentReplyKey(scope, threadId);
  const send = async (text: string) => {
    const body = text.trim();
    if (sending || !body) return;
    setSending(true);
    const result = await reply({ environmentId, input: { ...reference, threadId, body } });
    setSending(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: m(msg("Reply could not be posted")) });
      return;
    }
    unsentReplies.delete(draftKey);
    setTarget((current) => (current === target ? null : current));
    onRefresh();
  };

  const replyDialog = (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) setTarget(null);
      }}
    >
      <DialogPopup initialFocus={textarea} showCloseButton={!sending}>
        <DialogHeader>
          <DialogTitle>
            {gt`Replying to ${{ titles: comment.author?.login ?? "ghost" }}`}
          </DialogTitle>
          <p className="line-clamp-3 whitespace-pre-wrap break-words text-xs text-muted-foreground">
            {comment.body}
          </p>
        </DialogHeader>
        <DialogPanel>
          <PullRequestMarkdownEditor
            value={draft}
            textareaRef={textarea}
            cwd={detail.workspaceRoot}
            environmentId={environmentId}
            threadRef={threadRef}
            completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
            label={gt`Reply to this conversation`}
            saving={sending}
            mode="reply"
            onCancel={() => setTarget(null)}
            onSave={(body) => void send(body)}
            onDraftChange={(text) => {
              if (text) unsentReplies.set(draftKey, text);
              else unsentReplies.delete(draftKey);
            }}
          />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
  return { replyButtonFor, replyDialog };
}
