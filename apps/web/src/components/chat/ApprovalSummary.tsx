import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useLocale } from "gt-react";

import type { PendingApproval } from "../../session-logic";
import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { InlineButton } from "../ui/button";

/** What a command waiting for approval does, in the viewer's language. The command itself stays shown. */
export function ApprovalSummary({
  threadRef,
  approval,
  canOperateThread,
}: {
  threadRef: ScopedThreadRef;
  approval: PendingApproval;
  canOperateThread: boolean;
}) {
  const language = useLocale();
  // Older servers decode the missing setting as false, so true also proves the method exists.
  const settings = useServerConfigs().get(threadRef.environmentId)?.settings;
  const summarizes =
    settings?.approvalSummariesEnabled === true &&
    canOperateThread &&
    approval.isShellCommand === true &&
    approval.responseCapability === "live";
  const { data, isPending, error, refresh } = useEnvironmentQuery(
    summarizes
      ? orchestrationEnvironment.approvalSummary({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, requestId: approval.requestId, language },
        })
      : null,
  );
  const summary = data?.summary ?? null;
  if (summary === null && !isPending && error === null) return null;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-muted-foreground">
        <T context="label above a short explanation of a shell command, written by an AI model">
          AI summary
        </T>
      </span>
      {/* Two lines are kept free so the answers below rarely move when the summary arrives. */}
      <div aria-live="polite" className="min-h-[2lh] text-foreground select-text wrap-anywhere">
        {summary !== null ? (
          summary
        ) : isPending ? (
          <span className="text-muted-foreground">
            <T>Explaining this command…</T>
          </span>
        ) : (
          <span className="text-muted-foreground">
            <T>Could not explain this command.</T>{" "}
            <InlineButton onClick={refresh}>
              <T>Try again</T>
            </InlineButton>
          </span>
        )}
      </div>
    </div>
  );
}
