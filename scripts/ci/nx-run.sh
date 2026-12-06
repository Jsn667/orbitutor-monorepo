#!/bin/sh
# Run Nx targets of one project in CI.
#
#   sh scripts/ci/nx-run.sh <project> <target>...
#
# With NX_BASE set (pull requests): only the tasks a change reaches since the
# base (nx affected). Otherwise (pushes, manual runs): every task.
set -eu
project=$1
shift
targets=$(echo "$@" | tr ' ' ',')
if [ -n "${NX_BASE:-}" ]; then
	exec npx nx affected -t "$targets" --exclude="*,!$project" --base="$NX_BASE" --head="$NX_HEAD"
else
	exec npx nx run-many -t "$targets" -p "$project"
fi
