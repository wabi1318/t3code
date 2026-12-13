import { pendingIdleHandoffRun } from "@t3tools/client-runtime/state/context-window";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { Notice } from "../../components/ui/Notice";
import { setFreshSessionPending, useComposerDraftSettings } from "../../state/use-composer-drafts";
import { useQuietThreadStructure } from "../../state/use-thread-detail";

/**
 * Shown while `/clear` is armed, or after an idle handoff, whose next send the server starts fresh
 * with the handoff's reply. Mobile sends cannot keep the session after a handoff, so only an armed
 * `/clear` can be dismissed.
 */
export function FreshSessionNotice(props: {
  readonly threadKey: string;
  readonly threadRef: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const armed = useComposerDraftSettings(props.threadKey).freshContext === true;
  const structure = useQuietThreadStructure(props.threadRef);
  const idleHandoff =
    structure !== null && pendingIdleHandoffRun(structure.projection) !== undefined;
  if (!armed && !idleHandoff) return null;
  return (
    <View className="px-4 pb-3">
      <Notice
        message={
          armed
            ? gt`Your next message starts a fresh session. The agent won't see earlier messages in this thread.`
            : gt`This thread was handed off while idle. Your next message starts a fresh session that sees only the handoff's reply.`
        }
        icon="arrow.clockwise"
        floating
        {...(armed
          ? {
              onDismiss: () => setFreshSessionPending(props.threadKey, false),
              dismissLabel: gt`Keep the current session`,
            }
          : {})}
      />
    </View>
  );
}
