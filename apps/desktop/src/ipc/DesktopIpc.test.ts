import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "./DesktopIpc.ts";

it.effect("answers only top frames of app windows, and main-only methods only from main", () =>
  Effect.gen(function* () {
    const mainFrame = {};
    const additionalFrame = {};
    const appWindows = [
      { webContents: { id: 1, mainFrame } },
      { webContents: { id: 3, mainFrame: additionalFrame } },
    ] as unknown as Electron.BrowserWindow[];
    const invoke = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    const sync = new Map<string, DesktopIpc.DesktopIpcSyncListener>();
    const ipc = yield* DesktopIpc.DesktopIpc.pipe(
      Effect.provide(
        DesktopIpc.layer({
          removeHandler: (channel) => void invoke.delete(channel),
          handle: (channel, listener) => void invoke.set(channel, listener),
          removeAllListeners: (channel) => void sync.delete(channel),
          on: (channel, listener) => void sync.set(channel, listener),
        }).pipe(
          Layer.provide(
            Layer.mock(ElectronWindow.ElectronWindow, {
              main: Effect.succeedSome(appWindows[0]!),
              appWindowFor: (id) =>
                Effect.succeed(
                  Option.fromNullishOr(
                    appWindows.find((window) => window.webContents.id === id) ?? null,
                  ),
                ),
            }),
          ),
        ),
      ),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: "token",
        payload: Schema.Void,
        result: Schema.String,
        handler: () => Effect.succeed("secret"),
      }),
    );
    yield* ipc.handle({
      channel: "main-only",
      mainOnly: true,
      handler: () => Effect.succeed("secret"),
    });
    yield* ipc.handleSync({ channel: "token-sync", handler: () => Effect.succeed("secret") });

    const senders = {
      app: { sender: { id: 1 }, senderFrame: mainFrame },
      additionalApp: { sender: { id: 3 }, senderFrame: additionalFrame },
      appSubframe: { sender: { id: 1 }, senderFrame: {} },
      previewGuest: { sender: { id: 2 }, senderFrame: {} },
    };
    const results: Record<string, unknown> = {};
    for (const [name, sender] of Object.entries(senders)) {
      const event = { ...sender, returnValue: "unset" as unknown };
      sync.get("token-sync")!(event);
      const call = (channel: string) =>
        Effect.promise(() =>
          Promise.resolve(invoke.get(channel)!(sender, undefined)).catch(() => "rejected"),
        );
      results[name] = [yield* call("token"), event.returnValue, yield* call("main-only")];
    }
    assert.deepEqual(results, {
      app: ["secret", "secret", "secret"],
      additionalApp: ["secret", "secret", "rejected"],
      appSubframe: ["rejected", undefined, "rejected"],
      previewGuest: ["rejected", undefined, "rejected"],
    });
  }),
);
