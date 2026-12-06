#!/bin/sh
# Merge upstream LearnHarness into the monorepo (docs/UPSTREAM-SYNC.md in
# apps/mobile has the full steps and the checks after a sync).
#
#   npm run sync-upstream [-- <upstream ref>]      (default: upstream/main)
#
# The desktop app lives in apps/desktop and its core in packages/core, so an
# upstream commit cannot merge as it is. This script:
#   1. clones the upstream ref into a temporary folder,
#   2. rewrites its history with git filter-repo: src/core/,
#      components/session-core.ts and lib/svg-image-source.ts go to
#      packages/core/src/, everything else to apps/desktop/ (the same rules
#      as the monorepo merge, so the rewritten commits keep the same IDs and
#      each sync merges on top of the last one),
#   3. merges it into a new branch sync/upstream-<date>,
#   4. runs scripts/codemod-core-imports.ts, so new upstream imports of
#      ../src/core point at @orbitutor/core, and commits that separately.
#
# Needs git-filter-repo (in the Nix dev shell). It stops on a merge conflict:
# resolve it, commit, then run `node scripts/codemod-core-imports.ts` and
# commit the result.
set -eu

ref=${1:-main}
url=${UPSTREAM_URL:-https://github.com/amosblomqvist/learnharness.git}
root=$(git rev-parse --show-toplevel)
cd "$root"

if [ -n "$(git status --porcelain)" ]; then
	echo "sync-upstream: commit or stash your changes first." >&2
	exit 1
fi
command -v git-filter-repo >/dev/null || {
	echo "sync-upstream: git-filter-repo is missing (run inside nix develop)." >&2
	exit 1
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

git clone --quiet --branch "$ref" --single-branch "$url" "$tmp/upstream"
git -C "$tmp/upstream" filter-repo --quiet --force --filename-callback '
if filename.startswith(b"src/core/"): return b"packages/core/src/" + filename[len(b"src/core/"):]
if filename in (b"components/session-core.ts", b"lib/svg-image-source.ts"): return b"packages/core/src/" + filename.rsplit(b"/", 1)[1]
return b"apps/desktop/" + filename'

branch="sync/upstream-$(date +%Y-%m-%d)"
git switch --quiet --create "$branch"
git fetch --quiet "$tmp/upstream" "$ref:refs/upstream-sync/$ref"
if ! git merge --no-edit -m "chore(upstream): merge LearnHarness $ref" "refs/upstream-sync/$ref"; then
	echo "sync-upstream: resolve the conflicts on $branch, commit, then run" >&2
	echo "  node scripts/codemod-core-imports.ts && git commit -am 'chore(upstream): point new core imports at @orbitutor/core'" >&2
	exit 1
fi

node scripts/codemod-core-imports.ts
if [ -n "$(git status --porcelain)" ]; then
	git commit --quiet -am "chore(upstream): point new core imports at @orbitutor/core"
fi
echo "sync-upstream: merged into $branch. Run the checks in apps/mobile/docs/UPSTREAM-SYNC.md."
