#!/bin/sh
# Copy commit-ready files into repo-root/ (site + tools + docs).
# Plaintext data/ is never copied.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/repo-root"
mkdir -p "$DEST/site" "$DEST/tools" "$DEST/.github/workflows"

copy_dir() {
  src="$1"
  dest="$2"
  mkdir -p "$dest"
  # Remove files in dest that are no longer in src (except we only clean known trees)
  find "$dest" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  cp -a "$src"/. "$dest"/
}

copy_dir "$ROOT/site" "$DEST/site"
copy_dir "$ROOT/tools" "$DEST/tools"
# do not copy __pycache__
rm -rf "$DEST/tools/__pycache__"
find "$DEST/tools" -name '*.pyc' -delete 2>/dev/null || true
chmod +x "$DEST/tools/"*.sh "$DEST/tools/"*.mjs "$DEST/tools/"*.py 2>/dev/null || true
echo "synced to $DEST"
