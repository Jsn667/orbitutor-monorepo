#!/bin/sh
# Run one heavy command at a time on this computer: a full test suite, a
# mutation run, a production build or an Xcode build. Each session and each
# worktree shares one lock, so a second heavy command waits for the first.
#
# The command replaces this script and holds the lock itself. Thus a signal to
# the script's process id reaches the command. The lock opens when the command
# ends, with each child that inherited the lock. Do not start a server with it.
#
# Usage: sh scripts/heavy.sh <command> [arguments]
# ORBITUTOR_HEAVY_LOCK=<file> uses another lock file.
set -eu
[ $# -gt 0 ] || { echo "usage: sh scripts/heavy.sh <command> [arguments]" >&2; exit 2; }
# A heavy command that starts another one must not wait for itself.
[ -z "${ORBITUTOR_HEAVY:-}" ] || exec "$@"
export ORBITUTOR_HEAVY=1
lock="${ORBITUTOR_HEAVY_LOCK:-$HOME/.cache/orbitutor-heavy.lock}"
# The subshell is necessary: in dash, a failed redirect of `:` ends the script.
if ! { mkdir -p "$(dirname "$lock")" && (: >>"$lock"); } 2>/dev/null; then
	echo "[heavy] cannot open the lock file $lock. Set ORBITUTOR_HEAVY_LOCK to a file that you can write." >&2
	exit 73
fi
exec 9>>"$lock"
echo "[heavy] waiting for the lock: $*" >&2
if command -v lockf >/dev/null 2>&1; then
	# On macOS, `lockf 9` checks the lock again and again with no pause, and uses
	# most of a processor core. Thus try once, then sleep. 75 means "locked".
	while :; do
		status=0
		lockf -s -t 0 9 || status=$?
		[ "$status" -ne 0 ] || break
		[ "$status" -eq 75 ] || exit "$status"
		sleep 1
	done
elif command -v flock >/dev/null 2>&1; then
	flock 9
else
	echo "[heavy] no lockf or flock: running without a lock" >&2
fi
echo "[heavy] started" >&2
exec "$@"
