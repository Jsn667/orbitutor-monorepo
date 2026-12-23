#!/bin/sh
# Run one heavy command at a time on this computer: a full test suite, a
# mutation run, a production build or an Xcode build. Each session and each
# worktree shares one lock, so a second heavy command waits for the first.
# The lock ends with the command, also when the command is killed.
#
# Usage: sh scripts/heavy.sh <command> [arguments]
set -eu
[ $# -gt 0 ] || { echo "usage: sh scripts/heavy.sh <command> [arguments]" >&2; exit 2; }
# A heavy command that starts another one must not wait for itself.
[ -z "${ORBITUTOR_HEAVY:-}" ] || exec "$@"
export ORBITUTOR_HEAVY=1
lock="${ORBITUTOR_HEAVY_LOCK:-$HOME/.cache/orbitutor-heavy.lock}"
mkdir -p "$(dirname "$lock")"
echo "[heavy] waiting for the lock: $*" >&2
if command -v lockf >/dev/null 2>&1; then
	exec lockf -k "$lock" sh -c 'echo "[heavy] started" >&2; exec "$@"' heavy "$@"
elif command -v flock >/dev/null 2>&1; then
	exec flock "$lock" sh -c 'echo "[heavy] started" >&2; exec "$@"' heavy "$@"
fi
echo "[heavy] no lockf or flock: running without a lock" >&2
exec "$@"
