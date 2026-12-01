#!/usr/bin/env bash
# P00RIJA Chat — end-to-end encrypted messenger.
# Copyright (C) 2026 Poorija <p00rija@tutamail.com>
#
# Licensed under the GNU Affero General Public License, version 3 only.
# See LICENSE for the full text. Section 13 matters here: run a modified
# version as a network service and its users are entitled to your source.

# Sourced by the container builds and the Mac build, from the project's root. A
# build in a container rewrites package-lock.json (its npm is another version),
# and every build the generated schemas under src-tauri/gen/ (one set per
# platform); both are put back as they were when the script ends, so the tree
# still matches the commit the packages are named after.

KEPT_TREE="$(mktemp -d)"
[ -f package-lock.json ] && cp -p package-lock.json "$KEPT_TREE/package-lock.json"
[ -d src-tauri/gen/schemas ] && cp -Rp src-tauri/gen/schemas "$KEPT_TREE/schemas"
restore_tree() {
    [ -f "$KEPT_TREE/package-lock.json" ] && cp -pf "$KEPT_TREE/package-lock.json" package-lock.json
    if [ -d "$KEPT_TREE/schemas" ]; then
        rm -rf src-tauri/gen/schemas
        cp -Rp "$KEPT_TREE/schemas" src-tauri/gen/schemas
    fi
    rm -rf "$KEPT_TREE"
}
trap restore_tree EXIT
