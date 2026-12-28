import { assert, describe, it } from "vite-plus/test";

import { ADDITIONAL_WINDOW_ARGUMENT } from "../src/ipc/channels.ts";
import { verifyPreloadBundle } from "./verify-preload-bundle.mjs";

const validPreload = `
  const electron = require("electron");
  const PICK_FOLDER_CHANNEL = "desktop:pick-folder";
  const isAdditionalWindow = process.argv.includes("${ADDITIONAL_WINDOW_ARGUMENT}");
  electron.contextBridge.exposeInMainWorld("__clerk_internal_electron_passkeys", {});
  electron.contextBridge.exposeInMainWorld("desktopBridge", {
    getClientPlatform: () => process.platform,
    getLocalEnvironmentBootstraps: () => [],
    getPathForFile: () => "",
    pickFolder: (options) => electron.ipcRenderer.invoke(PICK_FOLDER_CHANNEL, options),
    ...(isAdditionalWindow ? {} : {
      appActivation: { setReady() {}, complete() {}, onRequest() {} },
      preview: { createTab() {} },
      webLinks: { setReady() {}, onOpen() {} },
    }),
  });
`;

describe("desktop preload bundle verifier", () => {
  it("rejects a required API whose exposed value is not callable", () => {
    assert.throws(
      () =>
        verifyPreloadBundle(
          validPreload.replace(
            "getClientPlatform: () => process.platform,",
            "getClientPlatform: undefined,",
          ),
        ),
      /missing executable APIs in main windows: getClientPlatform/,
    );
  });

  it("rejects dynamic imports with comments before the opening parenthesis", () => {
    assert.throws(
      () =>
        verifyPreloadBundle(`${validPreload}\nimport /* @vite-ignore */("unsupported-module");`),
      /dynamic import\(\)/,
    );
  });

  it("rejects unsupported require calls with comments before the opening parenthesis", () => {
    assert.throws(
      () => verifyPreloadBundle(`${validPreload}\nrequire /* @__PURE__ */ ("node:fs");`),
      /unsupported sandbox imports: node:fs/,
    );
  });

  it("accepts a preload that gives main-only APIs to the main window alone", () => {
    assert.doesNotThrow(() => verifyPreloadBundle(validPreload));
  });

  it.each([
    [
      "main-only APIs given to additional windows",
      validPreload.replace("isAdditionalWindow ? {} :", "false ? {} :"),
      /main-only APIs: appActivation, preview, webLinks/,
    ],
    [
      "main-only APIs missing from the main window",
      validPreload.replace("isAdditionalWindow ? {} :", "true ? {} :"),
      /in main windows: appActivation\.setReady, .*preview\.createTab, webLinks\.setReady/,
    ],
    [
      "an empty main-only API",
      validPreload.replace("{ createTab() {} }", "{}"),
      /in main windows: preview\.createTab/,
    ],
    [
      "an additional window without shared APIs",
      validPreload.replace(
        "pickFolder: (options)",
        "[isAdditionalWindow ? '' : 'pickFolder']: (options)",
      ),
      /in additional windows: pickFolder/,
    ],
  ])("rejects %s", (_name, preload, message) => {
    assert.throws(() => verifyPreloadBundle(preload), message);
  });
});
