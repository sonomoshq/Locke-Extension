#!/bin/bash
# Copyright © 2026 Sonomos, Inc. All rights reserved.
# Build "Locke Extension.appex", the Safari form of this extension.
#
#   npm run package                       # writes dist/safari
#   safari/build-appex.sh [--app-id ID] [--out DIR]
#
# Safari only finds the result inside a Mac app, in Contents/PlugIns. The app
# must be signed after the extension is put there. See safari/README.md.
#
# The result is ad-hoc signed, with the app group unsigned.locke. Some Macs
# refuse that group (see safari/README.md). A release re-signs it as the app is signed, with the group
# <TEAMID>.locke: Desktop-Frontend scripts/mac-sign.cjs.
#
# --app-id    bundle id of the app it goes into (default com.sonomos.desktop)
# --out       where to write it (default dist)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
app_id="com.sonomos.desktop" out="$root/dist"
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || { echo "missing value for $1" >&2; exit 2; }
  case "$1" in
    --app-id) app_id="$2" ;;
    --out) out="$2" ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift 2
done
web="$root/dist/safari"
[ -f "$web/manifest.json" ] || { echo "dist/safari is missing: run 'npm run package' first" >&2; exit 1; }

group="unsigned.locke"
version="$(plutil -extract version raw "$web/manifest.json")"
appex="$out/Locke Extension.appex"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

rm -rf "$appex"
mkdir -p "$appex/Contents/MacOS" "$appex/Contents/Resources"
cp -R "$web/" "$appex/Contents/Resources/"

xcrun swiftc -O -parse-as-library -application-extension -module-name LockeExtension \
  -target arm64-apple-macos13.0 -framework SafariServices \
  -Xlinker -e -Xlinker _NSExtensionMain \
  -o "$appex/Contents/MacOS/Locke Extension" \
  "$here/LockeRelay.swift" "$here/SafariWebExtensionHandler.swift"

cp "$here/Info.plist" "$appex/Contents/Info.plist"
plutil -replace CFBundleIdentifier -string "$app_id.safari-extension" "$appex/Contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$version" "$appex/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$version" "$appex/Contents/Info.plist"
plutil -replace LockeAppGroup -string "$group" "$appex/Contents/Info.plist"

cp "$here/entitlements.plist" "$work/entitlements.plist"
plutil -replace 'com\.apple\.security\.application-groups' -json "[\"$group\"]" "$work/entitlements.plist"

codesign --force --entitlements "$work/entitlements.plist" --sign - "$appex"
codesign --verify --strict "$appex"
echo "$appex"
