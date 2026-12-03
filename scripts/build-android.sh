#!/usr/bin/env bash
# P00RIJA Chat — end-to-end encrypted messenger.
# Copyright (C) 2026 Poorija <p00rija@tutamail.com>
#
# Licensed under the GNU Affero General Public License, version 3 only.
# See LICENSE for the full text. Section 13 matters here: run a modified
# version as a network service and its users are entitled to your source.

# Builds the Android client.
#
#   bash scripts/build-android.sh              # signed release APK + AAB
#   bash scripts/build-android.sh debug        # debug APK, installable immediately
#   bash scripts/build-android.sh arm64        # an arm64-only APK (smaller; every current phone)
#
# No Google account and no Play Console are needed for either: Android installs
# an APK signed with your own key. The $25 Play Console fee only applies to
# publishing on the store.

set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
# shellcheck source=/dev/null
source scripts/mobile-env.sh >/dev/null

INFO='\033[1;34m'; SUCCESS='\033[1;32m'; WARN='\033[1;33m'; ERROR='\033[1;31m'; NC='\033[0m'
log()  { printf "${INFO}▶ %s${NC}\n" "$1"; }
ok()   { printf "${SUCCESS}✓ %s${NC}\n" "$1"; }
warn() { printf "${WARN}! %s${NC}\n" "$1"; }
fail() { printf "${ERROR}✖ %s${NC}\n" "$1"; }

MODE="${1:-release}"

if [ -z "${ANDROID_HOME:-}" ] || [ ! -d "$ANDROID_HOME" ]; then
    fail "No Android SDK found. Install it with:  brew install --cask android-commandlinetools android-ndk"
    exit 1
fi
if [ -z "${NDK_HOME:-}" ] || [ ! -d "$NDK_HOME" ]; then
    fail "No Android NDK found. Install it with:  brew install --cask android-ndk"
    exit 1
fi

# Tauri rewrites the generated schemas under src-tauri/gen/ here too; they are
# put back, so the tree still matches the commit the packages are named after.
# After a change of capabilities, the new schemas come from `npx tauri android
# build` run directly.
# shellcheck source=scripts/keep-tree.sh
source scripts/keep-tree.sh

if [ ! -d src-tauri/gen/android ]; then
    log "Generating the Android project"
    npx tauri android init || exit 1
fi

# FCM (notifications while the app is closed): the publisher's Firebase file,
# kept outside the repository like the keystore, copied in for this build and
# removed when it ends. Without it the app is built as before, with FCM off.
GOOGLE_SERVICES="${P00RIJA_GOOGLE_SERVICES_JSON:-$HOME/.p00rija-android-signing/google-services.json}"
GS_TARGET="src-tauri/gen/android/app/google-services.json"
if [ -f "$GOOGLE_SERVICES" ]; then
    cp "$GOOGLE_SERVICES" "$GS_TARGET"
    trap 'rm -f "$GS_TARGET"; restore_tree' EXIT
    log "FCM: using the Firebase file at $GOOGLE_SERVICES"
else
    rm -f "$GS_TARGET"
    warn "No Firebase file at $GOOGLE_SERVICES: FCM stays off in this build (UnifiedPush still works)."
fi

KEYSTORE_PROPS="${P00RIJA_ANDROID_KEYSTORE_PROPERTIES:-$HOME/.p00rija-android-signing/keystore.properties}"
if [ "$MODE" != "debug" ] && [ ! -f "$KEYSTORE_PROPS" ]; then
    warn "No signing keystore at $KEYSTORE_PROPS — the APK will come out unsigned"
    warn "and Android will refuse to install it. Create one with:"
    echo "    bash scripts/android-keystore.sh"
fi

# Gradle writes a release APK into the "universal" slot whatever architectures it
# was asked for, so the arm64-only one is moved to a slot of its own and the
# universal one of this version, if there, is put back.
APKS="src-tauri/gen/android/app/build/outputs/apk"
SLOT="$APKS/universal/release"
ARM_APK="$APKS/arm64/release/app-arm64-release.apk"
VERSION="$(node -p "require('./src-tauri/tauri.conf.json').version")"

if [ "$MODE" = "arm64" ]; then
    log "Building the arm64-only release APK"
    held="$(mktemp -d)"
    if [ -f "$SLOT/app-universal-release.apk" ] \
        && grep -q "\"versionName\": *\"$VERSION\"" "$SLOT/output-metadata.json" 2>/dev/null; then
        cp -p "$SLOT/app-universal-release.apk" "$SLOT/output-metadata.json" "$held/"
    fi
    rm -f "$SLOT/app-universal-release.apk" "$SLOT/output-metadata.json" "$ARM_APK"
    npx tauri android build --apk --target aarch64
    built=$?
    if [ "$built" -eq 0 ] && [ ! -f "$ARM_APK" ] && [ -f "$SLOT/app-universal-release.apk" ]; then
        mkdir -p "$(dirname "$ARM_APK")"
        mv -f "$SLOT/app-universal-release.apk" "$ARM_APK"
        rm -f "$SLOT/output-metadata.json"
    fi
    if [ -f "$held/app-universal-release.apk" ]; then
        mkdir -p "$SLOT"
        cp -pf "$held/app-universal-release.apk" "$held/output-metadata.json" "$SLOT/"
    fi
    rm -rf "$held"
    [ "$built" -eq 0 ] || exit 1
    OUT="$(dirname "$ARM_APK")"
elif [ "$MODE" = "debug" ]; then
    log "Building the debug APK"
    npx tauri android build --debug --apk || exit 1
    OUT="src-tauri/gen/android/app/build/outputs/apk/universal/debug"
else
    log "Building the release APK and AAB"
    # An arm64-only package made before this is older code: build it again after.
    rm -f "$ARM_APK"
    npx tauri android build --apk --aab || exit 1
    OUT="src-tauri/gen/android/app/build/outputs"
fi

echo
log "Artifacts"
found=0
while IFS= read -r f; do
    [ -n "$f" ] || continue
    found=1
    printf "  %-8s %s\n" "$(du -h "$f" | cut -f1)" "$f"
done < <(find "$OUT" -type f \( -name "*.apk" -o -name "*.aab" \) 2>/dev/null)
[ "$found" -eq 0 ] && { fail "Nothing was produced."; exit 1; }

APK="$(find "$OUT" -name "*.apk" -type f 2>/dev/null | head -1)"
if [ -n "$APK" ] && [ -x "$ANDROID_HOME/build-tools/36.0.0/apksigner" ]; then
    echo
    log "Signature"
    "$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --print-certs "$APK" 2>&1 \
        | grep -E "Signer #1 certificate DN|DOES NOT VERIFY" | sed 's/^/  /' || true
fi

echo
echo "To install over USB:  adb install -r \"$APK\""
ok "Android build finished."
