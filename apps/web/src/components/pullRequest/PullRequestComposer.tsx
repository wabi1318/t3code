import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PullRequestDetailView,
  PullRequestRef,
  PullRequestReviewVerdict,
} from "@t3tools/contracts/pullRequest";
import { CheckIcon, ChevronDownIcon, MessageSquareIcon, Trash2Icon, XIcon } from "lucide-react";
import { msg, T, useGT, useMessages, select } from "gt-react";
import { useRef, useState, type RefObject } from "react";

import {
  Menu,
  MenuItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuTrigger,
  MenuSeparator,
} from "../ui/menu";
import { Button } from "../ui/button";
import { OpenPopupRegistration } from "../ui/open-popups";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { PullRequestCommentForm } from "./PullRequestCommentForm";
import { PullRequestReviewForm, VERDICTS } from "./PullRequestReviewForm";
import {
  pullRequestReviewKey,
  usePendingReviewComments,
  usePullRequestReviewStore,
} from "./pullRequestReviewStore";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";

import { changeRequestTermKind } from "./changeRequestTerm";
import { pullRequestReviewOutcomeLabel } from "./pullRequestPresentation";

export type PullRequestComposerRequest =
  | { mode: "comment" }
  | { mode: "review"; verdict?: PullRequestReviewVerdict };

function allowedVerdicts(detail: PullRequestDetailView) {
  return detail.capabilities.review.verdicts.filter((verdict) =>
    detail.viewerPermissions.verdicts.includes(verdict),
  );
}

function useCommentLabel(detail: PullRequestDetailView) {
  const gt = useGT();
  const term = changeRequestTermKind(sourceControlClients.get(detail.provider).changeRequest);
  return gt`Comment on ${select(
    { term },
    {
      mr: "merge request",
      cr: "change request",
      other: "pull request",
    },
  )}`;
}

export function PullRequestReviewMenu({
  anchor,
  reference,
  approved,
  detail,
  onOpen,
}: {
  detail: PullRequestDetailView;
  anchor: RefObject<HTMLButtonElement | null>;
  reference: PullRequestRef;
  approved?: boolean;
  onOpen: (request: PullRequestComposerRequest) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const reviewKey = pullRequestReviewKey(reference);
  const pendingCount = usePendingReviewComments(reference).length;
  const hasDraft = usePullRequestReviewStore((store) =>
    Boolean(store.summaries[reviewKey]?.trim() || store.commentBodies[reviewKey]?.trim()),
  );
  const commentLabel = useCommentLabel(detail);
  const canComment = detail.capabilities.comment && detail.viewerPermissions.comment;
  const verdicts = allowedVerdicts(detail);
  if (!canComment && verdicts.length === 0) return null;
  const label = verdicts.length > 0 ? gt({ context: "noun, composer mode" })`Review` : commentLabel;
  const trigger = (
    <Button
      ref={anchor}
      size="xs"
      variant="outline"
      onClick={verdicts.length === 0 ? () => onOpen({ mode: "comment" }) : undefined}
    >
      {approved ? (
        <CheckIcon
          role="img"
          aria-label={pullRequestReviewOutcomeLabel("approved", resolve)}
          className="size-3.5 text-success-foreground"
        />
      ) : (
        <MessageSquareIcon aria-hidden className="size-3.5" />
      )}
      <span className="@max-[34rem]/pr-header:sr-only">{label}</span>
      {pendingCount > 0 ? (
        <span className="tabular-nums">({pendingCount})</span>
      ) : hasDraft ? (
        <span
          role="img"
          aria-label={gt({ context: "unsent text" })`Draft`}
          className="size-1.5 rounded-full bg-info"
        />
      ) : null}
      {verdicts.length > 0 ? <ChevronDownIcon aria-hidden className="size-3" /> : null}
    </Button>
  );
  if (verdicts.length === 0) return trigger;
  return (
    <Menu>
      <MenuTrigger render={trigger} />
      <MenuPopup align="end">
        {canComment ? (
          <>
            <MenuItem onClick={() => onOpen({ mode: "comment" })}>
              <MessageSquareIcon />
              {commentLabel}
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        <MenuGroup>
          <MenuGroupLabel>{label}</MenuGroupLabel>
          {VERDICTS.filter(({ value }) => verdicts.includes(value)).map(
            ({ value, label, icon }) => (
              <MenuItem key={value} onClick={() => onOpen({ mode: "review", verdict: value })}>
                {icon}
                {value === "comment" ? resolve(msg("Review comment")) : resolve(label)}
              </MenuItem>
            ),
          )}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

export function PullRequestComposer({
  anchor,
  environmentId,
  reference,
  detail,
  shownHeadSha,
  actionPending,
  onCommentAction,
  onCommented,
  onReviewSubmitted,
  openReviewRequest,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  /** The head the reader was shown, which a background refresh of `detail` can run ahead of. */
  shownHeadSha: string | undefined;
  actionPending: boolean;
  onCommentAction: (
    body: string,
    action: "close" | "reopen",
  ) => Promise<{ readonly commentPosted: boolean }>;
  onCommented: () => void;
  onReviewSubmitted: () => void;
  anchor: RefObject<HTMLButtonElement | null>;
  openReviewRequest?: PullRequestComposerRequest | undefined;
}) {
  const gt = useGT();
  const term = changeRequestTermKind(sourceControlClients.get(detail.provider).changeRequest);
  const [open, setOpen] = useState(false);
  const [reviewPending, setReviewPending] = useState(false);
  const [requestedVerdict, setRequestedVerdict] = useState<PullRequestReviewVerdict>("comment");
  const [requestedMode, setRequestedMode] = useState<"comment" | "review">("comment");
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const reviewRef = useRef<HTMLTextAreaElement>(null);
  const pendingComments = usePendingReviewComments(reference);
  const clearComments = usePullRequestReviewStore((store) => store.clear);
  const reviewKey = pullRequestReviewKey(reference);
  const [answeredOpenRequest, setAnsweredOpenRequest] = useState(openReviewRequest);
  if (openReviewRequest !== answeredOpenRequest) {
    setAnsweredOpenRequest(openReviewRequest);
    setRequestedMode(openReviewRequest?.mode ?? "review");
    if (openReviewRequest?.mode === "review" && openReviewRequest.verdict) {
      setRequestedVerdict(openReviewRequest.verdict);
    }
    setOpen(true);
  }

  const commentLabel = useCommentLabel(detail);
  const canComment = detail.capabilities.comment && detail.viewerPermissions.comment;
  const verdicts = allowedVerdicts(detail);
  if (!canComment && verdicts.length === 0) return null;

  const mode = canComment ? (verdicts.length === 0 ? "comment" : requestedMode) : "review";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {open ? <OpenPopupRegistration /> : null}
      <PopoverPopup
        anchor={anchor}
        keepMounted
        side="bottom"
        align="end"
        sideOffset={8}
        width="lg"
        initialFocus={mode === "review" ? reviewRef : commentRef}
        aria-label={gt`${select(
          { term },
          {
            mr: "Merge request",
            cr: "Change request",
            other: "Pull request",
          },
        )} composer`}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          {canComment && verdicts.length > 0 ? (
            <ToggleGroup
              aria-label={gt`Composer mode`}
              variant="segmented"
              value={[mode]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "comment" || value === "review") setRequestedMode(value);
              }}
            >
              <Toggle value="comment">
                <T context="noun, composer mode">Comment</T>
              </Toggle>
              <Toggle value="review">
                {pendingComments.length > 0
                  ? gt`Review (${{ count: pendingComments.length }})`
                  : gt({ context: "noun, composer mode" })`Review`}
              </Toggle>
            </ToggleGroup>
          ) : (
            <PopoverTitle>
              {mode === "review"
                ? gt`Review ${select(
                    { term },
                    {
                      mr: "merge request",
                      cr: "change request",
                      other: "pull request",
                    },
                  )}`
                : commentLabel}
            </PopoverTitle>
          )}
          <div className="flex items-center gap-1">
            {mode === "review" && pendingComments.length > 0 ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Discard pending line comments`}
                title={gt`Discard pending line comments`}
                disabled={reviewPending}
                onClick={() => clearComments(reviewKey)}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            ) : null}
            <PopoverClose
              render={<Button size="icon-xs" variant="ghost" />}
              aria-label={gt`Close composer`}
            >
              <XIcon className="size-3.5" />
            </PopoverClose>
          </div>
        </div>
        {/* Keep forms mounted to preserve drafts and submit guards across dismissal. */}
        {verdicts.length > 0 ? (
          <div hidden={mode !== "review"}>
            <PullRequestReviewForm
              active={open && mode === "review"}
              environmentId={environmentId}
              reference={reference}
              headSha={shownHeadSha}
              completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
              verdicts={verdicts}
              approvalAdvisory={detail.viewerPermissions.approvalAdvisory === true}
              requestedVerdict={requestedVerdict}
              onVerdictChange={setRequestedVerdict}
              requestChangesSummaryRequired={sourceControlClients
                .get(detail.provider)
                .reviewSummaryRequired("request-changes")}
              textareaRef={reviewRef}
              pending={reviewPending}
              onPendingChange={setReviewPending}
              onSubmitted={() => {
                setRequestedVerdict("comment");
                setOpen(false);
                onReviewSubmitted();
              }}
              // A refusal usually means new commits, so show what the host has now.
              onRefused={onReviewSubmitted}
            />
          </div>
        ) : null}
        {canComment ? (
          <div hidden={mode !== "comment"}>
            <PullRequestCommentForm
              active={open && mode === "comment"}
              environmentId={environmentId}
              reference={reference}
              detail={detail}
              actionPending={actionPending}
              textareaRef={commentRef}
              onCommentAction={onCommentAction}
              onCommented={onCommented}
              onClose={() => setOpen(false)}
            />
          </div>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
