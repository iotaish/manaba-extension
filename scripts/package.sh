#!/bin/sh
set -e

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
ROOT_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
SRC_DIR="$ROOT_DIR/src"
DIST_DIR="$ROOT_DIR/dist"

VERSION=$(grep '"version"' "$SRC_DIR/manifest.json" | sed -E 's/.*"version": "([^"]+)".*/\1/')
VERSION_UNDERSCORE=$(echo "$VERSION" | tr '.' '_')

FIREFOX_DIR="$DIST_DIR/firefox"
FIREFOX_ZIP="$DIST_DIR/manaba-extension_firefox_v${VERSION_UNDERSCORE}.zip"
CHROMIUM_DIR="$DIST_DIR/chromium"
CHROMIUM_ZIP="$DIST_DIR/v${VERSION_UNDERSCORE}.zip"
SOURCE_ZIP="$DIST_DIR/manaba-extension_source_v${VERSION_UNDERSCORE}.zip"

if [ -d "$ROOT_DIR/vendor/key2pdf" ] && [ -f "$ROOT_DIR/vendor/key2pdf/package.json" ]; then
  bun "$SCRIPT_DIR/sync_key2pdf.ts"
fi

bun "$SCRIPT_DIR/build.ts"

mkdir -p "$DIST_DIR"

echo "[Packager] Packaging Firefox AMO build v${VERSION} -> ${FIREFOX_ZIP}"
(cd "$FIREFOX_DIR" && zip -FS -r "$FIREFOX_ZIP" . -x "background_sw.js" "*.DS_Store" "*__MACOSX*" "*.git*")

echo "[Packager] Packaging Chromium (Chrome / Edge) build v${VERSION} -> ${CHROMIUM_ZIP}"
(cd "$CHROMIUM_DIR" && zip -FS -r "$CHROMIUM_ZIP" . -x "*.DS_Store" "*__MACOSX*" "*.git*")

echo "[Packager] Packaging AMO review source archive v${VERSION} -> ${SOURCE_ZIP}"
rm -f "$SOURCE_ZIP"
(
  cd "$ROOT_DIR"
  INCLUDE_PATHS="src vendor/key2pdf scripts tests converter package.json bun.lock tsconfig.json biome.json bunfig.toml README.md"
  for optional in PRIVACY.md docs; do
    if [ -e "$optional" ]; then
      INCLUDE_PATHS="$INCLUDE_PATHS $optional"
    fi
  done
  # shellcheck disable=SC2086
  zip -FS -r "$SOURCE_ZIP" $INCLUDE_PATHS \
    -x "*.DS_Store" "*__MACOSX*" "*.git*" "*/.git" "vendor/key2pdf/.git/*" "vendor/key2pdf/dist/*" "vendor/key2pdf/node_modules/*" "dist/*" "node_modules/*"
)

echo "[Packager] Created:"
ls -lh "$FIREFOX_ZIP" "$CHROMIUM_ZIP" "$SOURCE_ZIP"
