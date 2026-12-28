#!/bin/bash
# Copyright © 2026 Sonomos, Inc. All rights reserved.
# Build "Locke Extension.appex", the Safari form of this extension.
#
#   npm run package                       # writes dist/safari
#   safari/build-appex.sh [--app-id ID] [--team TEAMID --identity NAME] [--out DIR]
#
# Safari only finds the result inside a Mac app, in Contents/PlugIns. The app
# must be signed after the extension is put there. See safari/README.md.
#
# --app-id    bundle id of the app it goes into (default com.sonomos.desktop)
# --team      Apple Developer team id. Without it the build is ad-hoc signed and
#             works only with Safari's "Allow unsigned extensions".
# --identity  the "Developer ID Application" certificate, required with --team
# --out       where to write it (default dist)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
app_id="com.sonomos.desktop" team="" identity="" out="$root/dist"
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || { echo "missing value for $1" >&2; exit 2; }
  case "$1" in
    --app-id) app_id="$2" ;;
    --team) team="$2" ;;
    --identity) identity="$2" ;;
    --out) out="$2" ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift 2
done
if [ -n "$team" ]; then
  [[ "$team" =~ ^[A-Z0-9]{10}$ ]] || { echo "--team must be a 10-character team id" >&2; exit 2; }
  [ -n "$identity" ] || { echo "--team needs --identity" >&2; exit 2; }
elif [ -n "$identity" ]; then
  echo "--identity needs --team" >&2; exit 2
fi
web="$root/dist/safari"
[ -f "$web/manifest.json" ] || { echo "dist/safari is missing: run 'npm run package' first" >&2; exit 1; }

# A group that starts with the team id needs no provisioning profile.
group="${team:-unsigned}.locke"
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

if [ -n "$team" ]; then
  codesign --force --options runtime --timestamp --entitlements "$work/entitlements.plist" --sign "$identity" "$appex"
else
  codesign --force --entitlements "$work/entitlements.plist" --sign - "$appex"
fi
codesign --verify --strict "$appex"
echo "$appex"
