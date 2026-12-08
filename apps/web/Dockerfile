# syntax=docker/dockerfile:1
#
# The OrbiTutor web app (app.orbitutor.com): apps/web's Next.js standalone
# server, see docs/web-app/PLAN.md, docs/web-app/RESTRUCTURE.md and
# docs/web-app/DEPLOY.md.
#
# Build from the MONOREPO ROOT (npm workspaces need the root lockfile):
#
#   docker buildx build --platform linux/amd64 \
#     -f apps/web/Dockerfile -t orbitutor-web .
#
# The build context filter is apps/web/Dockerfile.dockerignore (BuildKit
# reads <Dockerfile>.dockerignore next to the Dockerfile). The image builds
# only apps/web and the packages it uses (packages/core, packages/server,
# packages/ui); apps/desktop and its payload are not part of it.
#
# - No secrets are baked in: every key, URL and password comes from the
#   machine's environment at run time (Fly secrets). The context filter keeps
#   .env*, auth.json and the subscription credential files out of the build.
# - The image runs the standalone payload of `npm run build -w @orbitutor/web`
#   (Next `output: "standalone"`, the monorepo layout: the app server is
#   apps/web/server.js next to the traced node_modules), with Chromium for
#   puppeteer-core.

ARG NODE_IMAGE=node:26.14.0-trixie-slim

# ---------------------------------------------------------------------------
# Build: install the workspace, set up the Core plugins and build the Next
# standalone server payload.
FROM ${NODE_IMAGE} AS build
WORKDIR /repo
# The server never runs Electron. The install below leaves out the desktop
# (Electron is its devDependency); this guards the binary download anyway.
ENV NEXT_TELEMETRY_DISABLED=1 \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1

# Dependencies first, so a source change reuses this layer. Only the web app
# and the workspaces it builds from are installed (with their devDependencies:
# next build, tsc for the plugin types and @types/node); the desktop, the
# phone, the website, the parity tests and the root's devDependencies (turbo,
# prettier, tsx, concurrently: no build step here runs them) are left out.
# What it keeps sits where the lockfile puts it, so Next traces the same
# payload as from a full install, minus the desktop's electron stub (which
# headless.ts already treats as absent without its binary). Every workspace's
# package.json still comes along, as the lockfile links them all.
COPY package.json package-lock.json .nvmrc ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY packages/ui/package.json packages/ui/
COPY packages/mobile-desktop-parity/package.json packages/mobile-desktop-parity/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
COPY apps/mobile/package.json apps/mobile/
COPY apps/website/package.json apps/website/
RUN npm ci --workspace=@orbitutor/web --workspace=@orbitutor/server \
           --workspace=@orbitutor/ui --workspace=@orbitutor/core

COPY packages/core packages/core
COPY packages/server packages/server
COPY packages/ui packages/ui
COPY apps/web apps/web

# The Core plugins' dependencies, then the web build: `npm run build -w
# @orbitutor/web` builds the Core plugins and makes the standalone payload
# (static files, public/, the Core plugin packages). npm ci on linux
# installs the linux-x64-gnu binaries of @resvg/resvg-js and @napi-rs/canvas
# (pdf rendering); the shared Next config (@orbitutor/server/next-config)
# traces them and Photon's WASM into the payload.
RUN npm run plugins:setup -w @orbitutor/server
RUN npm run build -w @orbitutor/web
WORKDIR /repo/apps/web
# The migration runner (`npm run migrate`, the fly.toml release_command) is
# plain Node: its script and the SQL files ride next to the payload's
# apps/web/package.json; `pg` comes from the payload's node_modules (the
# Postgres stores import it).
RUN cp -R scripts db .next/standalone/apps/web/
# The payload must hold what the server opens at run time.
RUN test -f .next/standalone/apps/web/server.js \
 && test -d .next/standalone/apps/web/.next/static \
 && test -d .next/standalone/node_modules/@resvg/resvg-js-linux-x64-gnu \
 && test -d .next/standalone/node_modules/@napi-rs/canvas-linux-x64-gnu \
 && test -d .next/standalone/node_modules/@silvia-odwyer/photon-node \
 && test -d .next/standalone/node_modules/pg \
 && test -d .next/standalone/packages/server/core-plugins \
 && test -f .next/standalone/packages/server/runtime/plugin-loader.cjs \
 && node -e 'if (!require("./.next/standalone/apps/web/package.json").scripts?.migrate) { console.error("no migrate script in the payload"); process.exit(1); }'
# Never ship a dev secret, a key or the repo's tests.
RUN ! find .next/standalone -path '*/node_modules' -prune -o \( -name 'auth.json' -o -name '.env' -o -name '.env.*' -o -name '*.pem' -o -name '*-credentials.json*' \) -print | grep .

# ---------------------------------------------------------------------------
# Runtime: the payload, Chromium and nothing else from the build.
FROM ${NODE_IMAGE} AS runtime

# chromium: puppeteer-core's browser for the demo builder checks (WS9). The
# server starts the real binary, /usr/lib/chromium/chromium, not Debian's
# /usr/bin/chromium wrapper, which adds the flags in /etc/chromium.d (remote
# extensions, GPU rasterization) out of the server's sight. Chromium runs as the server's user: a separate
# user would need sudo or a setuid launcher in the image.
#
# Sandbox: the server never passes --no-sandbox; when the sandbox cannot
# start, demo checks fail with an error. Debian's chromium has only the
# namespace sandbox (the setuid helper is the separate chromium-sandbox
# package, not installed), so Chromium needs unprivileged user namespaces
# (clone(CLONE_NEWUSER) as the non-root "node" user) plus seccomp-bpf:
# https://chromium.googlesource.com/chromium/src/+/main/content/browser/zygote_host/zygote_host_impl_linux.cc
# https://chromium.googlesource.com/chromium/src/+/main/sandbox/linux/README.md
# - Fly Machines boot the image in a Firecracker VM with no container
#   seccomp profile (https://fly.io/blog/docker-without-docker/). Whether the
#   guest kernel allows unprivileged user namespaces is not documented:
#   check on a staging Machine with
#   `su node -s /bin/sh -c 'unshare --user true'`.
# - Under plain `docker run`, Docker's default seccomp profile refuses
#   clone(CLONE_NEWUSER) without CAP_SYS_ADMIN
#   (https://github.com/moby/profiles/blob/main/seccomp/default.json), so
#   demo checks fail there unless the run allows user namespaces (a seccomp
#   profile that permits CLONE_NEWUSER).
# fonts-liberation: a basic font set for Chromium and the renderers.
# tini: forwards SIGTERM to Node (drain, WS3) and reaps Chromium's orphaned
# child processes. On Fly, Fly's init is PID 1 and starts tini as its child,
# so tini runs with -s (ENTRYPOINT below) to register as a child subreaper:
# orphans are reparented to tini, not to Fly's init. Under plain `docker run`
# tini is PID 1 and -s changes nothing.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# - Next's standalone server binds HOSTNAME:PORT. Docker sets HOSTNAME to the
#   container name, so set it here; fly.toml sets it again for Fly.
# - ORBITUTOR_SCRATCH_DIR and LH_DATA_DIR are disposable per-machine caches.
#   User data lives in Postgres and R2, never on the machine disk (PLAN.md,
#   Durability).
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    NEXT_MANUAL_SIG_HANDLE=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    PUPPETEER_EXECUTABLE_PATH=/usr/lib/chromium/chromium \
    ORBITUTOR_SCRATCH_DIR=/var/lib/orbitutor/scratch \
    LH_DATA_DIR=/var/lib/orbitutor/data

# The payload is owned by root and read-only for the server. Only the caches
# and Next's .next/cache are writable by the unprivileged "node" user of the
# official Node image.
COPY --from=build /repo/apps/web/.next/standalone /app
RUN mkdir -p /var/lib/orbitutor/scratch /var/lib/orbitutor/data /app/apps/web/.next/cache \
 && chown -R node:node /var/lib/orbitutor /app/apps/web/.next/cache

USER node
# The app folder of the monorepo payload. `node server.js` starts the app
# server; `npm run migrate` (fly.toml release_command) resolves the script
# from the payload's apps/web/package.json.
WORKDIR /app/apps/web
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "-s", "--"]
CMD ["node", "server.js"]
