#!/usr/bin/env bash
# Builds Declutter in Release and installs it on the plugged-in iPhone (free Apple account: the build stops
# opening after 7 days, so run this weekly). The sign-in and the server address survive: same app, installed over.
# Usage, from mobile/:  scripts/reinstall-ios.sh [iPhone UDID]   (no argument: the plugged-in iPhone)
set -euo pipefail
cd "$(dirname "$0")/.."

export DECLUTTER_BUILD="$(date +%Y%m%d%H%M)"   # becomes the build number; Settings › About shows build + 7 days
# Sign with Smit's free Personal Team, never the company team his Apple ID is also in (the keychain's only
# certificate is the company's, so letting Expo pick would choose it). Set in the generated Xcode project, not in app
# config: the team is part of the config, so putting it there would change the update fingerprint.
TEAM="${DECLUTTER_TEAM:?Set DECLUTTER_TEAM to your Apple team ID (Xcode › Settings › Accounts)}"

device="${1:-}"
if [ -z "$device" ]; then
  json="$(mktemp)"
  xcrun devicectl list devices --json-output "$json" >/dev/null
  device="$(node -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).result.devices.find((x) => x.hardwareProperties.reality === "physical"
    && x.hardwareProperties.deviceType === "iPhone" && (x.connectionProperties.tunnelState === "connected" || (x.connectionProperties.pairingState === "paired"
    && x.connectionProperties.transportType === "wired")));
    if (d) console.log(d.hardwareProperties.udid);' "$json")"
  rm -f "$json"
  [ -n "$device" ] || { echo "No iPhone connected. Plug it in, unlock it, and run this again."; exit 1; }
fi

# A free profile lasts 7 days from when it's made, and Xcode reuses a cached one that's still valid: remove Declutter's
# (only Declutter's and its widget's) so this build gets a fresh one and About's date (build + 7 days) holds.
PROFILES=~/Library/Developer/Xcode/UserData/Provisioning\ Profiles
for f in "$PROFILES"/*.mobileprovision; do
  [ -e "$f" ] || continue
  name="$(security cms -D -i "$f" 2>/dev/null | plutil -extract Name raw - 2>/dev/null || true)"
  case "$name" in # the app's and its widget's (com.smitvalture.declutter.ExpoWidgetsTarget): both must be fresh
    "iOS Team Provisioning Profile: com.smitvalture.declutter"|"iOS Team Provisioning Profile: com.smitvalture.declutter."*) rm -f "$f" ;;
  esac
done

npx expo prebuild --platform ios --clean
# Free teams can't sign push (expo-notifications adds it); the reminders are local and don't need it.
/usr/libexec/PlistBuddy -c 'Delete :aps-environment' ios/Declutter/Declutter.entitlements 2>/dev/null || true
sed -i '' -E "s/^([[:space:]]*)PRODUCT_BUNDLE_IDENTIFIER = (.*);/\1DEVELOPMENT_TEAM = $TEAM;\n\1PRODUCT_BUNDLE_IDENTIFIER = \2;/" ios/*.xcodeproj/project.pbxproj

# xcodebuild, not `expo run:ios`: Expo only lets Xcode create the free provisioning profile (it expires weekly) when
# Expo picked the team itself.
xcodebuild -workspace ios/Declutter.xcworkspace -scheme Declutter -configuration Release -destination "id=$device" \
  -derivedDataPath ios/build -allowProvisioningUpdates -allowProvisioningDeviceRegistration -quiet build
xcrun devicectl device install app --device "$device" ios/build/Build/Products/Release-iphoneos/Declutter.app >/dev/null

app=ios/build/Build/Products/Release-iphoneos/Declutter.app
expires="$(security cms -D -i "$app/embedded.mobileprovision" | plutil -extract ExpirationDate raw -)"   # UTC, ISO 8601
real="$(date -j -u -f %Y-%m-%dT%H:%M:%SZ "$expires" +%s)"
shown="$(date -v+7d -j -f %Y%m%d%H%M "$DECLUTTER_BUILD" +%s)"
echo "Installed build $DECLUTTER_BUILD. It stops opening on $(date -r "$real" '+%-d %B %Y, %H:%M'): run this again before then."
if [ $((shown - real)) -gt 3600 ]; then
  echo "Warning: Xcode reused an older profile, so About shows a later date ($(date -r "$shown" '+%-d %B')) than the real one."
fi
