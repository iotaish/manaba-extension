#!/bin/sh
set -e

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
ROOT_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
SRC_DIR="$ROOT_DIR/src"
DIST_DIR="$ROOT_DIR/dist"
FIREFOX_DIR="$DIST_DIR/firefox"

# .env が存在する場合は読み込む (AMO_JWT_ISSUER / AMO_JWT_SECRET)
if [ -f "$ROOT_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT_DIR/.env"
  set +a
fi

if [ -z "$AMO_JWT_ISSUER" ] || [ -z "$AMO_JWT_SECRET" ]; then
  echo "[XPI Signer] Error: AMO_JWT_ISSUER および AMO_JWT_SECRET が設定されていません。" >&2
  echo "  1. https://addons.mozilla.org/developers/addon/api/key/ でAPIキーを発行" >&2
  echo "  2. プロジェクト直下の .env ファイルに以下を記載してください:" >&2
  echo "     AMO_JWT_ISSUER=user:xxxx:xxx" >&2
  echo "     AMO_JWT_SECRET=xxxxxxxxxxxxxxxx" >&2
  exit 1
fi

if [ -d "$ROOT_DIR/vendor/key2pdf" ] && [ -f "$ROOT_DIR/vendor/key2pdf/scripts/module_files.js" ]; then
  bun "$SCRIPT_DIR/sync_key2pdf.ts"
fi

bun "$SCRIPT_DIR/build.ts"

VERSION=$(grep '"version"' "$SRC_DIR/manifest.json" | sed -E 's/.*"version": "([^"]+)".*/\1/')
if echo "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+$'; then
  TAG_NAME="v${VERSION}.0"
else
  TAG_NAME="v${VERSION}"
fi
VERSION_UNDERSCORE=$(echo "$VERSION" | tr '.' '_')
XPI_NAME="v${VERSION_UNDERSCORE}.xpi"
XPI_FILE="$DIST_DIR/$XPI_NAME"
TMP_SIGN_DIR="$DIST_DIR/.web-ext-sign-tmp"

mkdir -p "$DIST_DIR"
rm -rf "$TMP_SIGN_DIR" "$FIREFOX_DIR/.amo-upload-uuid"
mkdir -p "$TMP_SIGN_DIR"

echo "[XPI Signer] Requesting Mozilla AMO unlisted signature for v${VERSION}..."
npx --yes web-ext sign \
  --source-dir="$FIREFOX_DIR" \
  --artifacts-dir="$TMP_SIGN_DIR" \
  --channel=unlisted \
  --api-key="$AMO_JWT_ISSUER" \
  --api-secret="$AMO_JWT_SECRET" \
  --ignore-files="background_sw.js" "*.DS_Store" "*__MACOSX*" "*.git*" \
  --timeout=300000 \
  --approval-timeout=1800000

GENERATED_XPI=$(find "$TMP_SIGN_DIR" -name "*.xpi" | head -n 1)
if [ -z "$GENERATED_XPI" ]; then
  echo "[XPI Signer] Error: 署名済み .xpi ファイルの生成に失敗しました。" >&2
  rm -rf "$TMP_SIGN_DIR"
  exit 1
fi

mv "$GENERATED_XPI" "$XPI_FILE"
rm -rf "$TMP_SIGN_DIR" "$FIREFOX_DIR/.amo-upload-uuid"

XPI_SIZE=$(ls -lh "$XPI_FILE" | awk '{print $5}')
echo "[XPI Signer] Signed XPI created: $XPI_FILE ($XPI_SIZE)"

if [ "$1" = "--upload" ]; then
  ORIGIN_REPO=$(git -C "$ROOT_DIR" remote get-url origin 2>/dev/null | sed -E 's#.*github\.com[:/]([^/]+/[^/.]+)(\.git)?$#\1#')
  echo "[XPI Signer] Uploading artifact to GitHub Release ${TAG_NAME} (${ORIGIN_REPO:-default})..."
  if [ -n "$ORIGIN_REPO" ]; then
    gh release upload "$TAG_NAME" "$XPI_FILE" -R "$ORIGIN_REPO" --clobber
  else
    gh release upload "$TAG_NAME" "$XPI_FILE" --clobber
  fi
  echo "[XPI Signer] Uploaded $XPI_NAME to GitHub Release ${TAG_NAME} successfully!"
fi
