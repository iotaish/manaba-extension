#!/bin/sh
set -e

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
exec bun "$SCRIPT_DIR/sync_key2pdf.ts" "$@"
