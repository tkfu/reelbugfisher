#!/usr/bin/env bash
# Build locally and force-push dist/ to the gh-pages branch.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

REMOTE="$(git remote get-url origin)"
SOURCE_SHA="$(git rev-parse --short HEAD)"

npm run build

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cp -R dist/. "$TMP/"
# Stop GitHub Pages from ignoring paths that look like Jekyll internals.
touch "$TMP/.nojekyll"

git -C "$TMP" init -q
git -C "$TMP" checkout -q -b gh-pages
git -C "$TMP" add -A
git -C "$TMP" \
  -c user.name="$(git log -1 --format='%an')" \
  -c user.email="$(git log -1 --format='%ae')" \
  commit -q -m "Deploy ${SOURCE_SHA}"
git -C "$TMP" push -f "$REMOTE" gh-pages

echo "Published ${SOURCE_SHA} → gh-pages (${REMOTE})"
echo "Site: https://tkfu.github.io/reelbugfisher/"
