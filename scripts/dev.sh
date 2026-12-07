#!/usr/bin/env bash
# The local dev loop: install what changed, then start the apps.
#
#   npm run dev                         # desktop, mobile and website together
#   npm run dev -- mobile               # one app, in the foreground (Expo keys work)
#   npm run dev -- desktop website      # any subset
#   npm run dev:web                     # the web app (npm run dev -- web): Postgres, sign-in and server in one go
#   npm run dev -- --no-electron        # the desktop's Next server only, no Electron window
#   npm run dev -- --install-only       # installs only, start nothing
#
# What runs where:
#   desktop  Next dev on http://localhost:3000 plus the Electron window (desktop:dev)
#   website  Next dev on http://localhost:3001
#   web      the web app on http://localhost:3000 with its own Postgres and mock or Google
#            sign-in (apps/web/scripts/local.ts). Not in the default set: it shares port 3000
#            with the desktop.
#   mobile   the Expo dev server (Metro) on :8081. The iPhone needs a dev build
#            once: npm run ios -w apps/mobile (see apps/mobile/AGENTS.md).
#
# Installs run only when needed: `npm ci` when a package.json or the lockfile
# changed, and the desktop's plugin setup when a plugin lockfile changed.
# Set ORBITUTOR_NO_NIX=1 to skip entering the Nix dev shell. With neither Nix nor
# Node 26, it offers to install one: Nix, or Node with Homebrew, mise, fnm or nvm.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

usage() { sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'; }

apps=()
electron=1
install=1
start=1
for arg in "$@"; do
	case "$arg" in
		desktop | mobile | website | web) apps+=("$arg") ;;
		--no-electron) electron=0 ;;
		--no-install) install=0 ;;
		--install-only) start=0 ;;
		-h | --help) usage; exit 0 ;;
		*) echo "dev: unknown argument '$arg'" >&2; usage >&2; exit 1 ;;
	esac
done
[ ${#apps[@]} -eq 0 ] && apps=(desktop mobile website)
has() { [[ " ${apps[*]} " == *" $1 "* ]]; }
if has web && has desktop; then
	echo "dev: web and desktop both use port 3000; start them one at a time." >&2
	exit 1
fi
say() { printf '\033[1m[dev]\033[0m %s\n' "$*"; }

# 1. The toolchain: the Nix dev shell when Nix is here, else the system Node.
# The flag lets a distro-packaged Nix, which keeps flakes off, read flake.nix.
enter_nix() {
	say "entering the Nix dev shell"
	exec nix --extra-experimental-features 'nix-command flakes' develop "$ROOT" --command bash "$0" "$@"
}
if [ -z "${IN_NIX_SHELL:-}" ] && [ -z "${ORBITUTOR_NO_NIX:-}" ] && command -v nix >/dev/null 2>&1; then
	enter_nix "$@"
fi
want_major=$(tr -dc '0-9' < .nvmrc)
node_ok() { command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge "$want_major" ]; }

# The system package that provides Nix on this Linux, as "<manager> <package>",
# asked of the package manager itself so only an installable one is offered.
linux_nix_pkg() {
	[ "$(uname -s)" = Linux ] || return 1
	if command -v apt-get >/dev/null 2>&1; then
		apt-cache show nix-setup-systemd >/dev/null 2>&1 && echo "apt-get nix-setup-systemd"
	elif command -v dnf >/dev/null 2>&1; then
		dnf -q info nix >/dev/null 2>&1 && echo "dnf nix"
	elif command -v pacman >/dev/null 2>&1; then
		pacman -Si nix >/dev/null 2>&1 && echo "pacman nix"
	elif command -v zypper >/dev/null 2>&1; then
		zypper -q search -x nix >/dev/null 2>&1 && echo "zypper nix"
	elif command -v apk >/dev/null 2>&1; then
		[ -n "$(apk search -qe nix 2>/dev/null)" ] && echo "apk nix"
	elif command -v xbps-install >/dev/null 2>&1; then
		xbps-query -R nix >/dev/null 2>&1 && echo "xbps-install nix"
	fi
}

# Make a just-installed Nix usable here, then rerun this script so it enters the dev shell.
after_nix_install() {
	command -v nix >/dev/null 2>&1 || export PATH="/nix/var/nix/profiles/default/bin:$PATH"
	command -v nix >/dev/null 2>&1 || { echo "dev: Nix installed, but 'nix' is not on PATH. Open a new terminal and run npm run dev again." >&2; exit 1; }
	say "Nix is installed; new terminals get it on PATH"
	if [ "${needs_group:-0}" -eq 1 ]; then
		# The daemon socket belongs to nix-users, which this login joined just now.
		command -v sg >/dev/null 2>&1 || { echo "dev: you were added to the nix-users group. Log out and back in, then run npm run dev again." >&2; exit 1; }
		exec sg nix-users -c "$(printf '%q ' bash "$0" "$@")"
	fi
	exec bash "$0" "$@"
}

install_nix_determinate() {
	say "running the Determinate Nix installer (it asks before it changes anything)"
	curl -fsSL https://install.determinate.systems/nix | sh -s -- install
	after_nix_install "$@"
}

install_nix_pkg() {
	local manager=${1%% *} pkg=${1#* }
	shift
	say "installing Nix with $manager (sudo asks for your password)"
	case "$manager" in
		apt-get) sudo apt-get install -y "$pkg" ;;
		dnf) sudo dnf install -y "$pkg" ;;
		pacman) sudo pacman -S --needed --noconfirm "$pkg" ;;
		zypper) sudo zypper install -y "$pkg" ;;
		apk) sudo apk add "$pkg" ;;
		xbps-install) sudo xbps-install -Sy "$pkg" ;;
	esac
	# Distro packages leave the daemon off and the user outside its group.
	if command -v systemctl >/dev/null 2>&1 && systemctl cat nix-daemon.socket >/dev/null 2>&1; then
		sudo systemctl enable --now nix-daemon.socket
	elif [ -x /etc/init.d/nix-daemon ] && command -v rc-update >/dev/null 2>&1; then
		sudo rc-update add nix-daemon && sudo rc-service nix-daemon start
	elif [ -d /etc/sv/nix-daemon ] && [ -d /var/service ]; then
		sudo ln -sf /etc/sv/nix-daemon /var/service/
	fi
	needs_group=0
	if getent group nix-users >/dev/null 2>&1 && ! id -nG | tr ' ' '\n' | grep -qx nix-users; then
		sudo usermod -aG nix-users "$USER"
		needs_group=1
	fi
	after_nix_install "$@"
}

# Put a Node of at least $want_major first on PATH, from a version manager or
# Homebrew. No Nix shell then: watchman, the JDK and the rest stay up to you.
use_node_bin() {
	export PATH="$1:$PATH"
	hash -r
	node_ok || { echo "dev: $1/node is $(node -v), still older than v$want_major." >&2; exit 1; }
	say "using Node $(node -v) from $1"
}
install_node_brew() {
	local formula=node
	brew info --formula "node@$want_major" >/dev/null 2>&1 && formula="node@$want_major"
	say "installing $formula with Homebrew"
	brew install "$formula"
	use_node_bin "$(brew --prefix "$formula")/bin"
}
install_node_mise() {
	mise install "node@$want_major"
	use_node_bin "$(mise where "node@$want_major")/bin"
}
install_node_fnm() {
	fnm install "$want_major"
	use_node_bin "$(dirname "$(fnm exec --using="$want_major" -- sh -c 'command -v node')")"
}
install_node_nvm() {
	local node_path
	node_path=$(bash -c '. "$NVM_DIR/nvm.sh" && nvm install "$1" >&2 && nvm which "$1"' _ "$want_major")
	use_node_bin "$(dirname "$node_path")"
}

# Offer every way this machine has to get a usable toolchain.
offer_toolchain() {
	local labels=() actions=() pkg choice i
	if [ -z "${ORBITUTOR_NO_NIX:-}" ]; then
		labels+=("Install Nix with the Determinate installer (recommended: the dev shell gives Node $want_major, watchman, the JDK, CocoaPods and the rest)")
		actions+=(install_nix_determinate)
		if pkg=$(linux_nix_pkg); then
			labels+=("Install Nix with ${pkg%% *} (package ${pkg#* })")
			actions+=("install_nix_pkg '$pkg'")
		fi
	fi
	command -v brew >/dev/null 2>&1 && { labels+=("Install Node $want_major with Homebrew, without Nix"); actions+=(install_node_brew); }
	command -v mise >/dev/null 2>&1 && { labels+=("Install Node $want_major with mise, without Nix"); actions+=(install_node_mise); }
	command -v fnm >/dev/null 2>&1 && { labels+=("Install Node $want_major with fnm, without Nix"); actions+=(install_node_fnm); }
	[ -s "${NVM_DIR:-}/nvm.sh" ] && { labels+=("Install Node $want_major with nvm, without Nix"); actions+=(install_node_nvm); }

	echo "How do you want to get the toolchain?"
	for i in "${!labels[@]}"; do echo "  $((i + 1))) ${labels[$i]}"; done
	echo "  q) Quit"
	read -r -p "Choose [1]: " choice || choice=q
	choice=${choice:-1}
	[[ "$choice" =~ ^[0-9]+$ ]] && [ "$choice" -ge 1 ] && [ "$choice" -le ${#labels[@]} ] || { echo "dev: nothing installed." >&2; exit 1; }
	eval "${actions[$((choice - 1))]}" '"$@"'
}

if ! node_ok; then
	if command -v node >/dev/null 2>&1; then problem="Node $(node -v) is older than v$want_major (.nvmrc)"; else problem="Node is missing"; fi
	if [ -t 0 ] && [ -t 1 ] && [ -z "${CI:-}" ] && [ -z "${IN_NIX_SHELL:-}" ]; then
		say "$problem, and there is no Nix to provide it."
		offer_toolchain "$@"
	else
		echo "dev: $problem. Use the Nix shell (nix develop; install Nix from https://determinate.systems/nix-installer/) or install Node $want_major." >&2
		exit 1
	fi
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

	if has desktop || has web; then
		plugins_marker=node_modules/.orbitutor-dev-plugins
		plugins_hash=$(fingerprint packages/server/plugins/*/package.json packages/server/plugins/*/package-lock.json)
		if [ "$(cat "$plugins_marker" 2>/dev/null)" != "$plugins_hash" ]; then
			say "preparing the plugins (plugins:setup)"
			npm run plugins:setup -w @orbitutor/server
			echo "$plugins_hash" > "$plugins_marker"
		else
			say "plugins are up to date"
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
if has web; then
	names+=(web)
	colors+=(cyan)
	cmds+=("npm run local -w @orbitutor/web")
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
