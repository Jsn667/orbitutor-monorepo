# OrbiTutor

An open-source tutor for your Mac and iPhone, based on [LearnHarness](https://github.com/amosblomqvist/learnharness) by Amos Blomqvist. This monorepo holds every part of it:

| Path              | What                                                                                                              | Stack                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `apps/desktop`    | The desktop app (the LearnHarness fork with Phone Access)                                                         | Next.js 16 + Electron                    |
| `apps/mobile`     | The iPhone app, a remote for the desktop app                                                                      | Expo 58 / React Native                   |
| `apps/web`        | The web app at app.orbitutor.com (sign-in, data in Postgres)                                                      | Next.js 16 on Fly.io                     |
| `apps/website`    | orbitutor.com                                                                                                     | Next.js on Cloudflare Workers (OpenNext) |
| `packages/core`   | `@orbitutor/core`: the pure core that the desktop, the web app and the phone share                                | TypeScript source, no build step         |
| `packages/server` | `@orbitutor/server`: the Node app layer the desktop and the web app share (agent, tools, stores, routes, plugins) | TypeScript source, no build step         |
| `packages/ui`     | `@orbitutor/ui`: the React app layer the desktop and the web app share (components, pages, styles)                | TypeScript source, no build step         |

## Setup

The quick way: run `npm run dev` (or `./scripts/dev.sh` when there is no Node at all). Without Nix or Node 26, it offers to install Nix for you (the Determinate installer, or your Linux distro's package via apt, dnf, pacman, zypper, apk or xbps), or Node 26 through Homebrew, mise, fnm or nvm. Homebrew has no Nix package, so on macOS Nix comes from the Determinate installer. [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) has the full startup guide, with readiness checks, data locations and fixes.

By hand:

1. Install [Nix](https://determinate.systems/nix-installer/) and, if you like, [direnv](https://direnv.net/) with nix-direnv.
2. Enter the dev shell: `nix develop`, or `direnv allow` once. It gives Node 26, watchman, the JDK, CocoaPods, Maestro, Wrangler and git-filter-repo. Xcode and the Android SDK stay system installs.
3. Install the JavaScript dependencies for every workspace: `npm ci`.
4. Prepare the desktop's source plugins: `npm run plugins:setup -w apps/desktop`.

## Dev loop

```bash
npm run dev                      # install what changed, then start all three apps
npm run dev -- mobile            # one app in the foreground (Expo's keys work)
npm run dev -- desktop website   # any subset
npm run dev -- --no-electron     # the desktop's Next server without the Electron window
npm run dev -- --install-only    # installs only
```

`scripts/dev.sh` enters the Nix dev shell when Nix is installed, runs `npm ci` only when a `package.json` or the lockfile changed, and runs the desktop's `plugins:setup` only when a plugin lockfile changed. It then starts the desktop (Next on http://localhost:3000 plus Electron), the website (http://localhost:3001) and the Expo dev server (Metro on :8081) together, with one prefixed log. Ctrl+C stops all of them. The iPhone needs a development build once: `npm run ios -w apps/mobile`.

## Everyday commands

[Turborepo](https://turborepo.com) runs the tasks of every workspace (`turbo.json`), in dependency order and with a local cache in `.turbo/`.

```bash
npm run dev:desktop     # the desktop app (next dev + Electron)
npm run dev:mobile      # the Expo dev server
npm run dev:website     # orbitutor.com on next dev
npm run typecheck       # every workspace
npm run lint
npm test                # the website's tests build it first (turbo.json)
npx turbo run test --filter=orbitutor-mobile   # one workspace
```

Run any other script of one workspace with `-w`, for example `npm run e2e:test -w apps/mobile`. Add a dependency to the workspace that uses it (`npm install <pkg> -w apps/desktop`; for the phone, `npx expo install <pkg>` inside `apps/mobile`). npm hoists the packages into the root `node_modules`, and the one root `package-lock.json` pins all of them.

Each app keeps its own rules in its `AGENTS.md` and its docs: `apps/desktop/docs/`, `apps/web/AGENTS.md` with `docs/web-app/`, `apps/mobile/docs/` and `apps/website/README.md`. The web app's local run (Postgres, mock sign-in, end-to-end tests) is section 6 of [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).

## Upstream LearnHarness

The desktop app is based on LearnHarness. Upstream syncs are paused: the shared app layer moved into `packages/server` and `packages/ui` (2026-12-07), and `npm run sync-upstream` still uses the old path rules. Updating those rules is required before the next sync; `apps/mobile/docs/UPSTREAM-SYNC.md` describes the previous process.

## License

AGPL-3.0-only. See `apps/desktop/LICENSE` and `apps/mobile/LICENSE`.
