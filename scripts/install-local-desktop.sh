#!/bin/bash
set -euo pipefail

if [[ $# -ne 0 || $(uname -s) != Darwin ]]; then
  echo 'Usage (macOS): vp run app-sync' >&2
  exit 1
fi

repo_dir=$(cd "$(dirname "$0")/.." && pwd)
destination='/Applications/T3 Code (Beta).app'
lock_dir="$repo_dir/release/.install-local-desktop.lock"
stage_dir=''
build_dir=''
replaced_app=''

mkdir -p "$repo_dir/release"
if ! mkdir "$lock_dir" 2>/dev/null; then
  echo "Another install may be running. Lock: $lock_dir" >&2
  exit 1
fi

cleanup() {
  if [[ -n "$replaced_app" && -d "$replaced_app" && ! -e "$destination" ]]; then
    mv "$replaced_app" "$destination"
  fi
  # A failed move to Trash leaves the previous app here; keep it so it can still be recovered.
  if [[ -n "$replaced_app" && ( -e "$replaced_app" || -L "$replaced_app" ) ]]; then
    echo "Previous app kept at: $replaced_app" >&2
  elif [[ -n "$stage_dir" ]]; then
    rm -rf "$stage_dir"
  fi
  [[ -z "$build_dir" ]] || rm -rf "$build_dir"
  rmdir "$lock_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cd "$repo_dir"
case $(uname -m) in
  arm64) arch=arm64 ;;
  x86_64) arch=x64 ;;
  *) echo 'Unsupported macOS architecture.' >&2; exit 1 ;;
esac
version=$(node -p "JSON.parse(require('node:fs').readFileSync('apps/desktop/package.json', 'utf8')).version")
identity_file="$HOME/.config/t3code/local-signing-identity"
export T3CODE_LOCAL_LAUNCHER=''
if [[ -f "$identity_file" ]]; then
  identity=$(<"$identity_file")
  if [[ ! "$identity" =~ ^[[:xdigit:]]{40}$ ]]; then
    echo "Expected a code signing certificate fingerprint in $identity_file" >&2
    exit 1
  fi
  electron=$(node -p "require('./apps/desktop/node_modules/electron/package.json').version")
  runtime=$({ printf '%s\n' "$arch" "$version" "$electron" "$identity"; cat apps/desktop/src/boot.ts; } | /usr/bin/shasum -a 256 | cut -d' ' -f1)
  export T3CODE_LOCAL_LAUNCHER="$identity-$runtime"
fi

T3CODE_DESKTOP_UPDATE_REPOSITORY='' GITHUB_REPOSITORY='' \
  vp run dist:desktop:artifact --platform mac --target dir --arch "$arch" \
  --output-dir "$repo_dir/release/local-desktop" --build-version "$version"

if [[ "$arch" == arm64 ]]; then
  source_app="$repo_dir/release/local-desktop/mac-arm64/T3 Code (Beta).app"
else
  source_app="$repo_dir/release/local-desktop/mac/T3 Code (Beta).app"
fi
[[ -f "$source_app/Contents/Info.plist" ]]
[[ ! -f "$source_app/Contents/Resources/app-update.yml" ]]
stage_dir=$(mktemp -d '/Applications/.t3-local-install.XXXXXX')
staged_app="$stage_dir/T3 Code (Beta).app"
ditto "$source_app" "$staged_app"

if [[ -n "$T3CODE_LOCAL_LAUNCHER" ]]; then
  resources="$staged_app/Contents/Resources"
  grep -aqF "$T3CODE_LOCAL_LAUNCHER" "$resources/app.asar" || {
    echo "Missing local launcher configuration. Rebuild the desktop app." >&2
    exit 1
  }
  builds="$HOME/Library/Application Support/T3 Code Local Builds/$runtime"
  mkdir -p -m 700 "$builds"
  marker="Contents/Resources/local-launcher"
  requirement="identifier \"com.t3tools.t3code\" and certificate leaf = H\"$identity\""

  # securityd grants a self-signed app access per CodeDirectory hash. Keep
  # this exact app installed and publish separately signed, immutable updates.
  if [[ -f "$destination/$marker" && "$(<"$destination/$marker")" == "$runtime" ]] &&
     /usr/bin/codesign --verify --strict --deep -R="$requirement" "$destination"; then
    build_dir=$(mktemp -d "$builds/build.XXXXXXXX")
    bundle="$build_dir/Update.bundle"
    mkdir -p "$bundle/Contents"
    mv "$resources" "$bundle/Contents/Resources"
    plist="$bundle/Contents/Info.plist"
    /usr/bin/plutil -create xml1 "$plist"
    /usr/bin/plutil -insert CFBundleIdentifier -string "com.t3tools.t3code.update.$runtime" "$plist"
    /usr/bin/plutil -insert CFBundlePackageType -string BNDL "$plist"
    /usr/bin/codesign --sign "$identity" --timestamp=none "$bundle"
    /usr/bin/codesign --verify --strict -R="identifier \"com.t3tools.t3code.update.$runtime\" and certificate leaf = H\"$identity\"" "$bundle"
    # Keep the last selected build and any older archive still open in a running process.
    previous=''
    if [[ -f "$builds/current" ]]; then previous=$(<"$builds/current"); fi
    printf '%s\n' "${build_dir##*/}" >"$build_dir/current"
    selected="$build_dir"
    build_dir=''
    mv -f "$selected/current" "$builds/current"
    for old in "$builds"/build.????????; do
      [[ "$old" != "$selected" && "${old##*/}" != "$previous" && ! -L "$old" ]] || continue
      archive="$old/Update.bundle/Contents/Resources/app.asar"
      [[ -f "$archive" && -O "$old" && -f "$old/Update.bundle/Contents/_CodeSignature/CodeSignature" ]] || continue
      if ! /usr/sbin/lsof -t "$archive" >/dev/null 2>&1; then
        rm -rf "$old"
      fi
    done
    echo "Installed signed update: $bundle"
    echo 'Quit and reopen T3 Code to use this build. The running app was not restarted.'
    exit 0
  fi
  printf '%s\n' "$runtime" >"$staged_app/$marker"
  /usr/bin/codesign --force --sign "$identity" --timestamp=none "$staged_app"
  /usr/bin/codesign --verify --deep --strict -R="$requirement" "$staged_app"
  rm -f "$builds/current"
fi

replaced_app="$stage_dir/T3 Code (Beta).previous.app"
if [[ -e "$destination" ]]; then
  mv "$destination" "$replaced_app"
fi
mv "$staged_app" "$destination"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$destination"
if [[ -e "$replaced_app" || -L "$replaced_app" ]]; then
  if [[ -x /usr/bin/trash ]]; then
    /usr/bin/trash -s "$replaced_app"
  else
    /usr/bin/osascript -l JavaScript - "$replaced_app" <<'JXA'
ObjC.import('Foundation');
function run(args) {
  const error = Ref();
  const previousApp = $.NSURL.fileURLWithPath(args[0]);
  if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError(previousApp, null, error)) {
    throw new Error(ObjC.unwrap(error[0].localizedDescription));
  }
}
JXA
  fi
fi
echo "Installed: $destination"
echo 'Previous version moved to Trash if present.'
echo 'Quit and reopen T3 Code to use this build. The running app was not restarted.'
