#!/usr/bin/env bash
# Build the native app icons from the one source picture (assets/icon-app.png).
#
#   bash tools/build-app-icons.sh
#
# Android: an adaptive icon. The launcher shows only the middle 72 of the 108 units of
# the foreground layer and cuts it to its own shape (circle, squircle, rounded square),
# so the picture is drawn inside the 66-unit safe zone on a transparent layer and the
# background layer is the picture's own dark blue. Before this the full-bleed picture sat
# on a white background, so launchers cut off the frame and showed white corners.
# The legacy (pre-Android 8) square and round icons are made from the same picture.
#
# iOS: Apple wants every AppIcon file square, opaque (no alpha) and full bleed; the system
# rounds the corners itself. The set used to hold the Tauri template's default logo.
#
# Needs ImageMagick 7 (`magick`). Writes into src-tauri/gen/android, src-tauri/icons/android
# and src-tauri/gen/apple. The PWA icons in assets/pwa-icons are left as they are (their
# maskable variants already keep the picture in the safe zone).
set -euo pipefail
cd "$(dirname "$0")/.."

SRC=assets/icon-app.png
BG='#0B183B'   # the picture's own background colour (11,24,59)
command -v magick >/dev/null || { echo "ImageMagick 7 (magick) is needed" >&2; exit 1; }
[ -f "$SRC" ] || { echo "missing $SRC" >&2; exit 1; }

TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
# The picture flattened on its background: opaque, full bleed.
magick "$SRC" -background "$BG" -alpha remove -alpha off "$TMP/flat.png"

android_res() {
  local res=$1
  # density: launcher size, foreground size
  for d in "mdpi 48 108" "hdpi 72 162" "xhdpi 96 216" "xxhdpi 144 324" "xxxhdpi 192 432"; do
    set -- $d
    local dir="$res/mipmap-$1" ls=$2 fg=$3
    mkdir -p "$dir"
    local inner=$(( fg * 66 / 108 ))
    # Foreground: picture in the 66-unit safe zone, the rest transparent.
    magick "$SRC" -resize "${inner}x${inner}" -background none -gravity center \
      -extent "${fg}x${fg}" -strip "PNG32:$dir/ic_launcher_foreground.png"
    # Legacy square: the picture with its own rounded corners.
    magick "$SRC" -resize "${ls}x${ls}" -strip "PNG32:$dir/ic_launcher.png"
    # Legacy round: picture at 84% on the background, cut to a circle.
    local r=$(( ls * 84 / 100 ))
    magick -size "${ls}x${ls}" "xc:$BG" \( "$SRC" -resize "${r}x${r}" \) -gravity center -composite \
      \( -size "${ls}x${ls}" xc:black -fill white -draw "circle $((ls/2)),$((ls/2)) $((ls/2)),0" \) \
      -alpha off -compose CopyOpacity -composite -strip "PNG32:$dir/ic_launcher_round.png"
  done
  mkdir -p "$res/mipmap-anydpi-v26" "$res/values"
  cat > "$res/mipmap-anydpi-v26/ic_launcher.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@color/ic_launcher_background"/>
  <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
XML
  cat > "$res/values/ic_launcher_background.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="ic_launcher_background">$BG</color>
</resources>
XML
}

android_res src-tauri/gen/android/app/src/main/res
android_res src-tauri/icons/android

# iOS: every file named in Contents.json, at its pixel size, opaque.
SET=src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset
node -e '
const c=require(process.argv[1]);
for (const i of c.images) if (i.filename) {
  const s=parseFloat(i.size), k=parseFloat(i.scale);
  console.log(i.filename+" "+Math.round(s*k));
}' "$PWD/$SET/Contents.json" | sort -u | while read -r name px; do
  magick "$TMP/flat.png" -resize "${px}x${px}" -alpha off -strip "PNG24:$SET/$name"
done
echo "icons built"
