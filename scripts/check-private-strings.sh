#!/usr/bin/env bash
# P00RIJA Chat — end-to-end encrypted messenger.
# Copyright (C) 2026 Poorija <p00rija@tutamail.com>
#
# Licensed under the GNU Affero General Public License, version 3 only.
# See LICENSE for the full text. Section 13 matters here: run a modified
# version as a network service and its users are entitled to your source.

# Looks for what must not leave this machine in the files about to be handed out.
#
#   bash scripts/check-private-strings.sh FILE-OR-FOLDER...
#
# The strings are the first column of tools/private-strings.txt (gitignored; the
# same list scripts/build-github-folder.sh replaces). Folders are walked; zip
# files (APK and app bundles too) and gzipped tars are looked into, names and
# contents; anything else is read as it is. Installers that compress themselves
# cannot be looked into, so the web payload they embed (dist/tauri) is to be
# given as well. A file that holds one is named; the string never is, because
# this output ends up in logs.
#
# Exit: 0 nothing found (or no list), 1 something found or unreadable.

set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIST="$ROOT/tools/private-strings.txt"

if [ ! -f "$LIST" ]; then
    echo "no tools/private-strings.txt: nothing to look for"
    exit 0
fi
NEEDLES="$(mktemp)"
trap 'rm -f "$NEEDLES"' EXIT
awk -F'\t' '$1 != "" && $1 !~ /^#/ { print $1 }' "$LIST" > "$NEEDLES"
[ -s "$NEEDLES" ] || { echo "tools/private-strings.txt holds no rule"; exit 0; }

found=0
# Reads everything it is given (no -q), so the writer of the pipe never breaks.
holds() { LC_ALL=C grep -aF -f "$NEEDLES" > /dev/null; }
report() { printf 'private string in: %s\n' "$1"; found=1; }
broken() { printf 'cannot be read, so not cleared of private strings: %s\n' "$1"; found=1; }

look() {
    local file="$1"
    case "$file" in
        *.zip|*.apk|*.aab)
            unzip -tqq "$file" > /dev/null 2>&1 || { broken "$file"; return; }
            if unzip -Z1 "$file" | holds || unzip -p "$file" 2>/dev/null | holds; then report "$file"; fi ;;
        *.tar.gz|*.tgz)
            tar -tzf "$file" > /dev/null 2>&1 || { broken "$file"; return; }
            if tar -tzf "$file" | holds || tar -xzOf "$file" 2>/dev/null | holds; then report "$file"; fi ;;
        *)
            [ -r "$file" ] || { broken "$file"; return; }
            if printf '%s\n' "${file##*/}" | holds || holds < "$file"; then report "$file"; fi ;;
    esac
}

for target in "$@"; do
    if [ -d "$target" ]; then
        while IFS= read -r -d '' file; do look "$file"; done < <(find "$target" -type f -print0)
    elif [ -e "$target" ]; then
        look "$target"
    else
        broken "$target"
    fi
done
exit "$found"
