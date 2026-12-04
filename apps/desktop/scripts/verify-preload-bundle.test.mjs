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
  it("rejects required API names that only appear in strings", () => {
    assert.throws(
      () =>
        verifyPreloadBundle(`
          "desktopBridge getClientPlatform getLocalEnvironmentBootstraps pickFolder";
          "__clerk_internal_electron_passkeys";
          require("electron");
        `),
      /missing executable APIs/,
    );
  });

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

  it("accepts a required API exposed through a function alias", () => {
    assert.doesNotThrow(() =>
      verifyPreloadBundle(`
        const readClientPlatform = () => process.platform;
        ${validPreload.replace(
          "getClientPlatform: () => process.platform,",
          "getClientPlatform: readClientPlatform,",
        )}
      `),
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

  it("accepts Electron sandbox module aliases", () => {
    assert.doesNotThrow(() =>
      verifyPreloadBundle(`
        ${validPreload}
        require("electron/common");
        require("electron/renderer");
        require("node:events");
        require("node:timers");
        require("node:url");
      `),
    );
  });

  it("runs a preload that reads the page's DOM while loading", () => {
    assert.doesNotThrow(() =>
      verifyPreloadBundle(`
        ${validPreload}
        const report = () => document.fullscreenElement;
        report();
        document.addEventListener("fullscreenchange", report);
        window.addEventListener("resize", report);
      `),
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

  it("ignores require-like text in strings and comments", () => {
    assert.doesNotThrow(() =>
      verifyPreloadBundle(`
        ${validPreload}
        const message = 'require("node:fs")';
        // require("node:path")
      `),
    );
  });
});
