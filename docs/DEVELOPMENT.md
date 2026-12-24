# Starting the apps locally

How to install, start, check and stop the OrbiTutor apps on a dev machine. It is written for coding agents first: every step is a command with an expected result, and the apps run without a terminal to type into. People can follow it too; `README.md` has the shorter version.

## Rules for agents

- **Ask before you install system software.** Installing Nix, Node or Xcode changes the user's machine and needs `sudo`. Tell the user what is missing and what to run (step 1); do not install it yourself unless they say so.
- **Run the dev servers in the background** and read their logs. They never exit on their own.
- **Check ports before you start.** The user may already run the apps. A busy port is not yours to free: ask before you stop a process you did not start.
- **Never touch the installed app's data** (`~/Library/Application Support/OrbiTutor` or `LearnHarness`). The dev servers do not use it (see "Where the data goes"). For tests with data, use the sandbox commands.
- **Model calls cost the user money.** Opening pages and calling routes is free; sending a chat turn with a real key is not. Use `dev:fresh` or the sandbox, which hide the keys, unless the user asks for real calls.

## 1. Toolchain

The repo needs Node 26 or later (`.nvmrc`). The Nix dev shell (`flake.nix`) gives Node 26 plus watchman, the JDK, CocoaPods, Maestro and Wrangler. The iPhone app also needs Xcode, which Nix cannot give.

Check what the machine has:

```bash
command -v nix && nix --version   # Nix present?
node -v                           # v26 or later?
```

| Result                   | What to do                                                                                                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nix is there             | Nothing. `npm run dev` enters the dev shell itself. Run any other command inside it with `nix develop --command <command>`.                                                                                                               |
| No Nix, Node 26 or later | Nothing. The scripts use the system Node (no watchman, JDK or CocoaPods).                                                                                                                                                                 |
| No Nix, older or no Node | Stop and ask the user to run `npm run dev` (or `./scripts/dev.sh` with no Node) in their own terminal. With a terminal, it offers to install Nix or Node 26. Without one, as in an agent's shell, it only prints the problem and exits 1. |

If `nix develop` fails with "experimental feature 'flakes' is disabled", the Nix comes from a distro package. Add `--extra-experimental-features 'nix-command flakes'`, as `scripts/dev.sh` does.

## 2. Install

```bash
npm run dev -- --install-only
```

This runs `npm ci` only when a `package.json` or `package-lock.json` changed, and the desktop's `plugins:setup` only when a plugin lockfile changed. The last line is `[dev] installs done`. Never run a bare `npm install` at the root (see `AGENTS.md`).

## 3. Keys (optional)

No key is needed to open any app. The desktop reads keys from `apps/desktop/.env.local` or `apps/desktop/auth.json`; `apps/desktop/.env.example` lists them all, commented out. Copy it to `.env.local` and uncomment only the keys you set: an empty `KEY=` hides the same key in `auth.json`. Restart the desktop server after you change `.env.local`. Do not create or change the user's key files unless they ask.

## 4. Start

| App               | Command (from the repo root)           | URL                     | Ready when                                                   |
| ----------------- | -------------------------------------- | ----------------------- | ------------------------------------------------------------ |
| Desktop, headless | `npm run dev -- desktop --no-electron` | <http://localhost:3000> | `curl -s -o /dev/null -w '%{http_code}' <URL>` is `200`      |
| Desktop + window  | `npm run dev -- desktop`               | the same                | the same, plus the Electron window opens                     |
| Website           | `npm run dev -- website`               | <http://localhost:3001> | the same check is `200`                                      |
| Phone (Metro)     | `npm run dev -- mobile`                | `localhost:8081`        | `curl -s localhost:8081/status` is `packager-status:running` |
| All three         | `npm run dev`                          | all of the above        | all of the above                                             |

- Prefer `--no-electron` when you only need the server or a browser. The Electron window needs a desktop session and adds nothing to API checks.
- Add `--no-install` to skip step 2 when you just ran it.
- The first request to a route compiles it, so the first answer can take seconds. Poll the check with a timeout (for example 60 seconds) instead of one try.
- Before you start, check the ports: `lsof -nP -iTCP:3000 -iTCP:3001 -iTCP:8081 -sTCP:LISTEN`. `scripts/dev.sh` only warns about a busy port; it does not stop. If the app the user runs there is the one you need, use it and do not start a second one.
- The phone app needs a development build on the iPhone or the simulator once: `npm run ios -w apps/mobile` (Xcode required). Metro alone shows nothing. Pairing with the desktop and Release builds: `apps/mobile/docs/SETUP.md`.

## 5. Stop

Stop only the process you started: send it SIGINT (as Ctrl+C does), or kill its process group. With several apps, `npm run dev` runs them under `concurrently`, which stops them all together.

## 6. The web app

The web app is its own workspace, `apps/web` (package `@orbitutor/web`): a multi-user Next.js server with sign-in through OAuth, each user's data in Postgres, files in object storage and keys encrypted per user. It shares the app layer with the desktop (`packages/server`, `packages/ui`) and never imports `apps/desktop`. The design is in `docs/web-app/PLAN.md` (layout: `docs/web-app/RESTRUCTURE.md`); deploying is `docs/web-app/DEPLOY.md`; its rules are in `apps/web/AGENTS.md`. Locally it needs no Docker: Postgres comes from Homebrew and runs as a throwaway cluster. On a Mac with no Homebrew Postgres (Homebrew has none for Intel), start Docker, and `npm run dev:web` uses its Postgres. A mock sign-in provider stands in for Google.

Needs Node 26 and Postgres 18 binaries or Docker (`brew install postgresql@18`; Nix users get Node from the dev shell). Check: `node -v` is v26 or later and `ls /opt/homebrew/opt/postgresql@18/bin/initdb` exists.

### Quickest check: the smoke run

```bash
npm run smoke -w @orbitutor/web
```

One command, no keys, no cost. It starts Postgres, applies the migrations, starts the mock sign-in provider, a fake model and the server, then signs in, connects a key, sends a message, reloads, restarts the server and checks the history came back from Postgres. It stops everything it started, also on failure. Ready when it prints `SMOKE PASSED`.

### Postgres

| Command                             | What it does                                                                                              |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `npm run db -w @orbitutor/web`      | Starts a private cluster in `apps/web/.hosted-dev/pgdata` on `127.0.0.1:54329`. Never a system service.   |
| `npm run db:stop -w @orbitutor/web` | Stops it.                                                                                                 |
| `npm run migrate -w @orbitutor/web` | Applies the pending migrations in `apps/web/db/migrations/` as the owner role (`DATABASE_MIGRATION_URL`). |

- The cluster has two roles: `orbitutor_owner` owns the tables and runs migrations; `orbitutor_app` is what the app connects as. The app role cannot bypass row-level security, so each user only sees their own rows.
- Start over: stop it and delete `apps/web/.hosted-dev/`.
- Migrations are plain SQL files `NNNN_name.sql`, applied in order, each in one transaction, recorded with a checksum in `schema_migrations`. The runner refuses a file that changed after it was applied: never edit one, add a new number. Production runs the same command as Fly's `release_command`.
- With Docker, `apps/web/docker-compose.hosted.yml` gives Postgres 17, MinIO and a mock sign-in server on the same ports (CI uses Docker services).

### Try it in a browser

```bash
npm run dev:web
```

One command; Ctrl-C stops everything it started. It installs what changed (like `npm run dev`), writes `apps/web/.env.local`, the web app's one env file, on the first run (a copy of `apps/web/.env.example` with fresh secrets and data folders under `apps/web/.hosted-dev/`), starts Postgres, applies the migrations, starts the sign-in provider and the server, and opens <http://localhost:3000> once `/api/healthz` answers. Then: the sign-in page, onboarding (pick a provider, paste a key), the chat.

- **Sign-in:** without Google credentials it uses the mock provider, which signs every login in as `dev@orbitutor.test`. To sign in with a real Google account, fill in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `apps/web/.env.local`: an OAuth client of type "Web application" with redirect URI `http://localhost:3000/api/auth/callback/google`, and while the consent screen is in Testing, your account listed as a test user. The next start uses Google.
- Provider keys and proxy variables in your shell are left out of the server's environment (the web app refuses to start with them; users bring their own keys).
- The data stays between runs. Start over: delete `apps/web/.hosted-dev/` (the env file can stay). To set up by hand instead, copy `apps/web/.env.example` to `apps/web/.env.local` and fill it in; the comments explain each value.
- Options: `PORT=3002 npm run dev:web` (Google's redirect URI must then use that port); `npm run local -w @orbitutor/web -- --no-open` skips the Nix shell and installs and does not open the browser.
- The pieces one at a time, as the script runs them: `npm run db`, `npm run migrate`, `npm run dev-idp` (prints the mock sign-in variables) and `npm run dev`, each `-w @orbitutor/web`; `npm run db:stop -w @orbitutor/web` stops Postgres.

The web app and the desktop both default to port 3000: run one at a time, or start one on another port.

A real provider key in onboarding means real model calls that cost money. For free turns, point the custom endpoint at the fake model (`packages/server/tests/helpers/fake-openai-provider.ts`) and set `ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN` to its origin (the smoke run shows how).

### Web app checks

- Unit, contract and real-Postgres tests: `npx turbo run typecheck test --filter=@orbitutor/web` (the shared layer's own: `--filter=@orbitutor/server --filter=@orbitutor/ui`). They start their own temporary Postgres; nothing needs to run first.
- End to end: `npm run e2e -w @orbitutor/web` (Playwright). It makes one e2e build (`npm run build:e2e -w @orbitutor/web`: a production build with the test sign-in switched on at build time), then starts its own stack each run: a temporary Postgres, the mock sign-in provider, a fake model, several standalone servers of that build (each with its own port, machine id and data folders) and a router that mimics Fly's `fly-replay`. No server writes a tracked file. Suites: login security, tenant isolation, secrets at rest, failover and performance budgets; the login suite also makes the normal production build and checks it refuses the test sign-in. It takes several minutes.
  - Only the harness self-tests: `npm run e2e:harness -w @orbitutor/web`.
  - One suite, after `npm run build:e2e -w @orbitutor/web`: `npx playwright test --config apps/web/e2e/playwright.config.ts apps/web/e2e/suites/<name>.spec.ts` from the repo root.

## Where the data goes

| Command                                   | Learning data                                                     | Keys                                             | Port |
| ----------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------ | ---- |
| `npm run dev` (desktop)                   | `apps/desktop/data/` (gitignored)                                 | env, `.env.local`, then `apps/desktop/auth.json` | 3000 |
| `npm run dev:fresh -w apps/desktop`       | `apps/desktop/.fresh-data/`, wiped at each start                  | none: a new user                                 | 3005 |
| `npm run desktop:sandbox -w apps/desktop` | a copy of the golden test data in the system temp folder          | none                                             | 3008 |
| Installed `OrbiTutor.app`                 | `~/Library/Application Support/OrbiTutor/data`                    | `auth.json` next to it                           | —    |
| `npm run dev:web`                         | Postgres (`apps/web/.hosted-dev/`); files in `ORBITUTOR_BLOB_DIR` | per user, encrypted in Postgres                  | 3000 |

The Electron window of `npm run dev` keeps its own window state in `~/Library/Application Support/OrbiTutor-dev`, apart from the installed app. Use `dev:fresh` to test first-run or keyless behavior, and the sandbox to test against realistic data.

## Checks

From the root, through Turborepo: `npm run typecheck`, `npm run lint`, `npm test`, or one package with `npx turbo run <task> --filter=<package>`. The package names are `orbitutor` (desktop), `@orbitutor/web`, `orbitutor-mobile`, `@orbitutor/website`, `@orbitutor/core`, `@orbitutor/server`, `@orbitutor/ui` and `@orbitutor/mobile-desktop-parity`. The tests need no keys and no running server; some bind loopback ports, so a running dev server can get in the way.

### Run one test file

The test scripts of `packages/ui`, `apps/web` and `apps/desktop` load `scripts/test/dom-assert-guard.mjs` first. Without it, a failing `assert.equal(element, null)` on a page element prints the whole DOM and React tree, and the process can use all memory (87 GB seen). Thus give the same `--import` flags when you run one file. Run the command in the workspace folder.

```bash
NODE_ENV=test npx tsx --test --import ../../scripts/test/dom-assert-guard.mjs tests/study-summary-ui.test.tsx
```

- `apps/web`: add `--import ./tests/helpers/app-basics.ts` after the guard.
- `apps/desktop`: add `--import ./tests/helpers/desktop-basics.ts` after the guard.
- `NODE_OPTIONS=--max-old-space-size=2048` does not stop this growth. Only the guard and a check of a boolean, a text or a count stop it.

### Fast checks

- **Which tests.** While you build, run the test files that you know: the new ones, and those that `git grep` finds for the changed module. Do not trust `jest --findRelatedTests` alone on the phone. It does not find the tests that open the app through the router (`tests/app-*.test.tsx`). Thus the full suite must still run once before each push.
- **One heavy command at a time.** The full suites, the mutation run, the production builds and Xcode use all cores and much memory. Two at once are slower, and the phone suite then fails at random. `scripts/heavy.sh` gives all sessions and worktrees one lock:

```bash
sh scripts/heavy.sh npx turbo run test --filter=@orbitutor/ui
```

- **The wait for the lock can be long.** Start the command in the background, and continue with other work.
- **No servers.** A server that the command leaves on keeps the lock. For an Xcode build of the phone, use `npx expo run:ios --no-bundler`, and start Metro without `heavy.sh`.
- **The phone in the Simulator.** Use one test Simulator for all checks of a task, and leave it on between them. Turn it off at the end of the task. A change of JavaScript or TypeScript needs no new Xcode build: start Metro in your worktree and open the installed development build. Build again only when native code changes: a native package, `app.json`, `app.config.ts`, a config plugin or `apps/mobile/modules/`. Start Metro again after a change in `packages/server` or `apps/mobile/src/solo`, because Metro builds the lesson engine when it starts. A build that you reuse can show an old commit in its performance panel, so make a new build before you measure performance.

## Problems and fixes

| Symptom                                                     | Cause                                                                                            | Fix                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `dev: Node vX is older than v26 (.nvmrc)`                   | No Nix and an old system Node.                                                                   | Step 1.                                                    |
| `GET /api/stt/token 503`, at page load (twice in dev)       | No `DEEPGRAM_API_KEY`. The page asks for a dictation token early; harmless.                      | Ignore it, or add the key (step 3).                        |
| `GET /api/stt/token 502` with "token grant failed (403)"    | The Deepgram key's role is below Member.                                                         | Use a key with the Member role or higher.                  |
| `[dev] warning: port 3000 is in use`                        | Another server holds the port, often the user's own dev server.                                  | Use that server, or ask the user before you stop it.       |
| Desktop errors about plugins, `.sdk/` or `core-plugins/`    | Plugin setup is stale.                                                                           | `npm run plugins:setup -w apps/desktop`, then start again. |
| A new `.env.local` value has no effect                      | Next reads `.env.local` only at start, and an env variable wins over it.                         | Restart the desktop server; check `env` for the same name. |
| The phone app shows nothing after Metro starts              | No development build on the device.                                                              | `npm run ios -w apps/mobile`.                              |
| `db -w @orbitutor/web`: `initdb not found`                  | No Postgres binaries.                                                                            | `brew install postgresql@18` (ask the user first).         |
| The web app exits: "Hosted mode refuses to start: X is set" | A provider key or proxy variable is in the environment; hosted mode never uses server-wide keys. | Unset it in the shell that starts the server.              |
| Every request returns 401 or redirects to `/sign-in`        | No session, or the sign-in provider variables are missing.                                       | Sign in; check `AUTH_PROVIDERS` and its client variables.  |
| `tsc` reports an error in a file nobody changed             | A stale `apps/desktop/tsconfig.tsbuildinfo`.                                                     | Delete it and run the typecheck again.                     |

## More

- Desktop: `apps/desktop/docs/development.md` (upstream's guide: configuration variables, debugging captures, smoke scripts) and `apps/desktop/AGENTS.md`.
- Phone: `apps/mobile/AGENTS.md` and `apps/mobile/docs/SETUP.md`.
- Website: `apps/website/README.md`.
- Web app: `apps/web/AGENTS.md`, `docs/web-app/` (plan, layout, workstreams, deploy checklist, owner tasks) and `packages/server/HOOKS.md` (the hooks the web app installs).
- Shared packages: `packages/server/AGENTS.md` and `packages/ui/AGENTS.md`.
