#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
out=${1:?Pass an output directory}
mkdir -p "$out"
out=$(cd "$out" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for sdk in iphoneos iphonesimulator; do
  destination='generic/platform=iOS'
  if [[ $sdk == iphonesimulator ]]; then destination='generic/platform=iOS Simulator'; fi
  xcodebuild -project "$root/mobile/ios/FireLater.xcodeproj" -scheme FireLater \
    -configuration Release -destination "$destination" -derivedDataPath "$work" CODE_SIGNING_ALLOWED=NO build
  app="$work/Build/Products/Release-$sdk/FireLater.app"
  if [[ $sdk == iphoneos ]]; then
    mkdir -p "$work/Payload"
    ditto "$app" "$work/Payload/FireLater.app"
    ditto -c -k --keepParent "$work/Payload" "$out/FireLater-iOS-unsigned.ipa"
  else
    codesign --force --sign - "$app"
    codesign --verify --strict "$app"
    ditto -c -k --keepParent "$app" "$out/FireLater-iOS-Simulator.zip"
  fi
done
