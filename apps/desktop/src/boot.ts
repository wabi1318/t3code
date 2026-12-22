// oxlint-disable effecttsgo/node-builtin-import -- Verify local updates before loading the application runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

declare const __T3CODE_LOCAL_LAUNCHER__: string;

// Only app-sync pins a signing certificate and runtime version. Resolve the
// selected build once so a later install cannot switch code under a running app.
function localUpdate(launcher: string) {
  const [certificate, runtime] = launcher.split("-");
  if (!certificate || !runtime || !/^[a-f0-9]{40}-[a-f0-9]{64}$/i.test(launcher)) {
    throw new Error("Invalid local T3 Code launcher configuration.");
  }
  const directory = NodePath.join(
    NodeOS.homedir(),
    "Library/Application Support/T3 Code Local Builds",
    runtime,
  );
  const pointer = NodePath.join(directory, "current");
  if (!NodeFS.existsSync(pointer)) return null;
  const build = NodeFS.readFileSync(pointer, "utf8").trim();
  if (!/^build\.[a-zA-Z0-9]{8}$/.test(build)) throw new Error("Invalid local T3 Code build.");
  const bundle = NodePath.join(directory, build, "Update.bundle");
  NodeChildProcess.execFileSync("/usr/bin/codesign", [
    "--verify",
    "--strict",
    `-R=identifier "com.t3tools.t3code.update.${runtime}" and certificate leaf = H"${certificate}"`,
    bundle,
  ]);
  return NodePath.join(bundle, "Contents/Resources/app.asar/apps/desktop/dist-electron");
}

const update = __T3CODE_LOCAL_LAUNCHER__ ? localUpdate(__T3CODE_LOCAL_LAUNCHER__) : null;
if (update) {
  require(NodePath.join(update, "compileCache.cjs"));
  require(NodePath.join(update, "main.cjs"));
} else {
  require("./compileCache.cjs");
  require("./main.cjs");
}
