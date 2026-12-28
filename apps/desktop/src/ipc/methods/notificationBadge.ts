import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { SET_NOTIFICATION_BADGE_CHANNEL } from "../channels.ts";

const NotificationBadge = Schema.Struct({
  count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 })),
  image: Schema.NullOr(
    Schema.String.check(
      Schema.isMaxLength(16_384),
      Schema.isPattern(/^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i),
    ),
  ),
});

function applyNotificationBadge(
  platform: NodeJS.Platform,
  { count, image }: typeof NotificationBadge.Type,
): void {
  try {
    if (Electron.BrowserWindow.getFocusedWindow()) count = 0;
    if (platform === "win32") {
      const overlay = count > 0 && image ? Electron.nativeImage.createFromDataURL(image) : null;
      for (const window of Electron.BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.setOverlayIcon(
            overlay?.isEmpty() ? null : overlay,
            count > 0 ? `${count} threads with new notifications` : "",
          );
        }
      }
    } else if (platform === "darwin" || platform === "linux") {
      Electron.app.setBadgeCount(count);
    }
  } catch (error) {
    Effect.runSync(Effect.logWarning("Could not update notification badge", error));
  }
}

export const installNotificationBadge = Effect.fn("desktop.ipc.installNotificationBadge")(
  function* () {
    const ipc = yield* DesktopIpc.DesktopIpc;
    const app = yield* ElectronApp.ElectronApp;
    const platform = yield* HostProcess.Platform;
    // Each window counts only the notifications it presented, so the badge shows their sum.
    const windowBadges = new Map<number, typeof NotificationBadge.Type>();
    const watchedSenders = new Set<number>();
    const applyTotal = () => {
      const badges = [...windowBadges.values()];
      const count = badges.reduce((total, badge) => total + badge.count, 0);
      // The overlay image is drawn with its window's own number, so show none rather than a wrong one.
      const image = badges.find((badge) => badge.count === count)?.image ?? null;
      applyNotificationBadge(platform, { count, image });
    };
    // A reloaded or crashed renderer starts with nothing pending and never sends its old count back.
    const forgetWhenGone = (senderId: number) => {
      const contents = Electron.webContents.fromId(senderId);
      if (contents === undefined || watchedSenders.has(senderId)) return;
      watchedSenders.add(senderId);
      const onNavigation = (
        event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      ) => {
        if (event.isMainFrame && !event.isSameDocument) forget();
      };
      const forget = () => {
        contents.removeListener("did-start-navigation", onNavigation);
        contents.removeListener("render-process-gone", forget);
        contents.removeListener("destroyed", forget);
        watchedSenders.delete(senderId);
        windowBadges.delete(senderId);
        applyTotal();
      };
      contents.on("did-start-navigation", onNavigation);
      contents.once("render-process-gone", forget);
      contents.once("destroyed", forget);
    };
    const clear = () => {
      windowBadges.clear();
      applyNotificationBadge(platform, { count: 0, image: null });
      for (const window of Electron.BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(SET_NOTIFICATION_BADGE_CHANNEL);
      }
    };
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: SET_NOTIFICATION_BADGE_CHANNEL,
        payload: NotificationBadge,
        result: Schema.Void,
        handler: (badge, event) =>
          Effect.sync(() => {
            if (badge.count > 0 && Electron.BrowserWindow.getFocusedWindow()) {
              clear();
              return;
            }
            const senderId = event?.sender.id ?? 0;
            if (badge.count === 0) {
              windowBadges.delete(senderId);
            } else {
              windowBadges.set(senderId, badge);
              forgetWhenGone(senderId);
            }
            applyTotal();
          }),
      }),
    );
    yield* app.on("browser-window-focus", clear);
    yield* app.on("before-quit", clear);
    yield* Effect.addFinalizer(() => Effect.sync(clear));
  },
);
