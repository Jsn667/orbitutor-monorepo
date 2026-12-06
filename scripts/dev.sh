#!/usr/bin/env bash
# The local dev loop: install what changed, then start the apps.
#
#   npm run dev                         # desktop, mobile and website together
#   npm run dev -- mobile               # one app, in the foreground (Expo keys work)
#   npm run dev -- desktop website      # any subset
#   npm run dev -- --no-electron        # the desktop's Next server only, no Electron window
#   npm run dev -- --install-only       # installs only, start nothing
#
# What runs where:
#   desktop  Next dev on http://localhost:3000 plus the Electron window (desktop:dev)
#   website  Next dev on http://localhost:3001
#   mobile   the Expo dev server (Metro) on :8081. The iPhone needs a dev build
#            once: npm run ios -w apps/mobile (see apps/mobile/AGENTS.md).
#
# Installs run only when needed: `npm ci` when a package.json or the lockfile
# changed, and the desktop's plugin setup when a plugin lockfile changed.
# Set ORBITUTOR_NO_NIX=1 to skip entering the Nix dev shell.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

usage() { sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; }

apps=()
electron=1
install=1
start=1
for arg in "$@"; do
	case "$arg" in
		desktop | mobile | website) apps+=("$arg") ;;
		--no-electron) electron=0 ;;
		--no-install) install=0 ;;
		--install-only) start=0 ;;
		-h | --help) usage; exit 0 ;;
		*) echo "dev: unknown argument '$arg'" >&2; usage >&2; exit 1 ;;
	esac
done
[ ${#apps[@]} -eq 0 ] && apps=(desktop mobile website)
has() { [[ " ${apps[*]} " == *" $1 "* ]]; }
say() { printf '\033[1m[dev]\033[0m %s\n' "$*"; }

# 1. The toolchain: the Nix dev shell when Nix is here, else the system Node.
if [ -z "${IN_NIX_SHELL:-}" ] && [ -z "${ORBITUTOR_NO_NIX:-}" ] && command -v nix >/dev/null 2>&1; then
	say "entering the Nix dev shell"
	exec nix develop "$ROOT" --command "$0" "$@"
fi
command -v node >/dev/null 2>&1 || { echo "dev: Node is missing. Install Nix (see README.md) or Node $(cat .nvmrc)." >&2; exit 1; }
node_major=$(node -p 'process.versions.node.split(".")[0]')
want_major=$(tr -dc '0-9' < .nvmrc)
if [ "$node_major" -lt "$want_major" ]; then
	echo "dev: Node $(node -v) is older than v$want_major (.nvmrc). Use the Nix shell: nix develop." >&2
	exit 1
fi
export NEXT_TELEMETRY_DISABLED=1

# 2. Installs, each only when its inputs changed since the last run.
fingerprint() { cat "$@" 2>/dev/null | shasum -a 256 | cut -d' ' -f1; }
if [ "$install" -eq 1 ]; then
	deps_marker=node_modules/.orbitutor-dev-deps
	deps_hash=$(fingerprint package.json package-lock.json apps/*/package.json packages/*/package.json)
	if [ ! -d node_modules ] || [ "$(cat "$deps_marker" 2>/dev/null)" != "$deps_hash" ]; then
		say "installing dependencies (npm ci)"
		npm ci --no-audit --no-fund
		echo "$deps_hash" > "$deps_marker"
	else
		say "dependencies are up to date"
	fi

	if has desktop; then
		plugins_marker=node_modules/.orbitutor-dev-plugins
		plugins_hash=$(fingerprint apps/desktop/plugins/*/package.json apps/desktop/plugins/*/package-lock.json)
		if [ "$(cat "$plugins_marker" 2>/dev/null)" != "$plugins_hash" ]; then
			say "preparing the desktop plugins (plugins:setup)"
			npm run plugins:setup -w apps/desktop
			echo "$plugins_hash" > "$plugins_marker"
		else
			say "desktop plugins are up to date"
		fi
	fi
fi
[ "$start" -eq 1 ] || { say "installs done"; exit 0; }

# 3. Start the apps.
port_busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
names=()
cmds=()
colors=()
if has desktop; then
	port_busy 3000 && say "warning: port 3000 is in use; the desktop's Next server needs it"
	names+=(desktop)
	colors+=(blue)
	if [ "$electron" -eq 1 ]; then cmds+=("npm run desktop:dev -w apps/desktop"); else cmds+=("npm run dev -w apps/desktop"); fi
fi
if has website; then
	port_busy 3001 && say "warning: port 3001 is in use; the website needs it"
	names+=(website)
	colors+=(magenta)
	cmds+=("PORT=3001 npm run dev -w apps/website")
fi
if has mobile; then
	port_busy 8081 && say "warning: port 8081 is in use; Metro needs it"
	names+=(mobile)
	colors+=(green)
	cmds+=("npm run start -w apps/mobile")
fi

if [ ${#cmds[@]} -eq 1 ]; then
	say "starting ${names[0]}"
	exec bash -c "${cmds[0]}"
fi

say "starting ${names[*]} (Ctrl+C stops all)"
input=()
has mobile && input=(--handle-input --default-input-target mobile)
exec npx concurrently --kill-others-on-fail \
	--names "$(IFS=,; echo "${names[*]}")" \
	--prefix-colors "$(IFS=,; echo "${colors[*]}")" \
	"${input[@]}" \
	"${cmds[@]}"
