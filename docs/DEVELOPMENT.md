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

## 6. The web app (hosted mode)

The web app is the desktop's Next.js server run as a multi-user server (`ORBITUTOR_HOSTED=1`): sign-in with OAuth, each user's data in Postgres, files in object storage, keys encrypted per user. The design is in `docs/web-app/PLAN.md`; deploying is `docs/web-app/DEPLOY.md`. Locally it needs **no Docker**: Postgres comes from Homebrew and runs as a throwaway cluster, and a mock sign-in provider stands in for Google.

Needs Node 26 and Postgres 18 binaries (`brew install postgresql@18`; Nix users get Node from the dev shell). Check: `node -v` is v26 or later and `ls /opt/homebrew/opt/postgresql@18/bin/initdb` exists.

### Quickest check: the smoke run

```bash
npm run hosted:smoke -w orbitutor
```

One command, no keys, no cost. It starts Postgres, applies the migrations, starts the mock sign-in provider, a fake model and the server, then signs in, connects a key, sends a message, reloads, restarts the server and checks the history came back from Postgres. It stops everything it started, also on failure. Ready when it prints `SMOKE PASSED`.

### Postgres

| Command                               | What it does                                                                                                  |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `npm run hosted:db -w orbitutor`      | Starts a private cluster in `apps/desktop/.hosted-dev/pgdata` on `127.0.0.1:54329`. Never a system service.   |
| `npm run hosted:db:stop -w orbitutor` | Stops it.                                                                                                     |
| `npm run hosted:migrate -w orbitutor` | Applies the pending migrations in `apps/desktop/db/migrations/` as the owner role (`DATABASE_MIGRATION_URL`). |

- The cluster has two roles: `orbitutor_owner` owns the tables and runs migrations; `orbitutor_app` is what the app connects as. The app role cannot bypass row-level security, so each user only sees their own rows.
- Start over: stop it and delete `apps/desktop/.hosted-dev/`.
- Migrations are plain SQL files `NNNN_name.sql`, applied in order, each in one transaction, recorded with a checksum in `schema_migrations`. The runner refuses a file that changed after it was applied: never edit one, add a new number. Production runs the same command as Fly's `release_command`.
- With Docker, `apps/desktop/docker-compose.hosted.yml` gives Postgres 17, MinIO and a mock sign-in server on the same ports (CI uses Docker services).

### Try it in a browser

1. Copy the env file: `cp apps/desktop/.env.hosted.example apps/desktop/.env.hosted.local` (git-ignored). The database URLs already match `hosted:db`. Set:
   - `BETTER_AUTH_URL=http://localhost:3000`
   - `BETTER_AUTH_SECRET` and `ORBITUTOR_KEK_V1`: each the output of `openssl rand -base64 32`; `ORBITUTOR_KEK_ACTIVE=1`
   - `ORBITUTOR_SCRATCH_DIR` and `LH_DATA_DIR`: two temp folders (never the installed app's data folder)
   - Leave `R2_ENDPOINT` empty: files then go to a local folder.
2. Sign-in, either:
   - **Mock (no setup):** `npm run hosted:dev-idp -w orbitutor` in the background. It signs every login in as `dev@orbitutor.test` and prints the variables to add (`ORBITUTOR_E2E=1`, `AUTH_PROVIDERS=mock-oidc`, `MOCK_OIDC_*`).
   - **Real Google:** an OAuth client of type "Web application" with redirect URI `http://localhost:3000/api/auth/callback/google`; set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
3. Start, in this order:
   ```bash
   npm run hosted:db -w orbitutor
   npm run hosted:migrate -w orbitutor
   npm run dev:hosted -w orbitutor
   ```
   Ready when `curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/healthz` is `200`. Open <http://localhost:3000>: the sign-in page, then onboarding (pick a provider, paste a key).
4. Stop: SIGINT the `dev:hosted` and `hosted:dev-idp` processes, then `npm run hosted:db:stop -w orbitutor`.

A real provider key in onboarding means real model calls that cost money. For free turns, point the custom endpoint at the fake model from `apps/desktop/tests/helpers/` and set `ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN` to its origin (the smoke run shows how).

### Web app checks

- Unit, contract and real-Postgres tests are part of `npm test -w orbitutor` (the `hosted-*`, `pg-*` and `store-contract-*` files). They start their own temporary Postgres; nothing needs to run first.
- End to end: `npm run e2e -w orbitutor` (Playwright). It starts its own stack each run: a temporary Postgres, the mock sign-in provider, two app instances and a router that mimics Fly's `fly-replay`. Suites: login security, tenant isolation, secrets at rest, failover and performance budgets. It takes several minutes; run one suite with `npx playwright test --config e2e/playwright.config.ts e2e/suites/<name>.spec.ts` from `apps/desktop`.

## Where the data goes

| Command                                   | Learning data                                                         | Keys                                             | Port |
| ----------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------ | ---- |
| `npm run dev` (desktop)                   | `apps/desktop/data/` (gitignored)                                     | env, `.env.local`, then `apps/desktop/auth.json` | 3000 |
| `npm run dev:fresh -w apps/desktop`       | `apps/desktop/.fresh-data/`, wiped at each start                      | none: a new user                                 | 3005 |
| `npm run desktop:sandbox -w apps/desktop` | a copy of the golden test data in the system temp folder              | none                                             | 3008 |
| Installed `OrbiTutor.app`                 | `~/Library/Application Support/OrbiTutor/data`                        | `auth.json` next to it                           | —    |
| `npm run dev:hosted -w orbitutor`         | Postgres (`apps/desktop/.hosted-dev/`); files in `ORBITUTOR_BLOB_DIR` | per user, encrypted in Postgres                  | 3000 |

The Electron window of `npm run dev` keeps its own window state in `~/Library/Application Support/OrbiTutor-dev`, apart from the installed app. Use `dev:fresh` to test first-run or keyless behavior, and the sandbox to test against realistic data.

## Checks

From the root, through Turborepo: `npm run typecheck`, `npm run lint`, `npm test`, or one package with `npx turbo run <task> --filter=<package>`. The package names are `orbitutor` (desktop), `orbitutor-mobile`, `@orbitutor/website` and `@orbitutor/core`. The tests need no keys and no running server; some bind loopback ports, so a running dev server can get in the way.

## Problems and fixes

| Symptom                                                      | Cause                                                                                            | Fix                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `dev: Node vX is older than v26 (.nvmrc)`                    | No Nix and an old system Node.                                                                   | Step 1.                                                    |
| `GET /api/stt/token 503`, at page load (twice in dev)        | No `DEEPGRAM_API_KEY`. The page asks for a dictation token early; harmless.                      | Ignore it, or add the key (step 3).                        |
| `GET /api/stt/token 502` with "token grant failed (403)"     | The Deepgram key's role is below Member.                                                         | Use a key with the Member role or higher.                  |
| `[dev] warning: port 3000 is in use`                         | Another server holds the port, often the user's own dev server.                                  | Use that server, or ask the user before you stop it.       |
| Desktop errors about plugins, `.sdk/` or `core-plugins/`     | Plugin setup is stale.                                                                           | `npm run plugins:setup -w apps/desktop`, then start again. |
| A new `.env.local` value has no effect                       | Next reads `.env.local` only at start, and an env variable wins over it.                         | Restart the desktop server; check `env` for the same name. |
| The phone app shows nothing after Metro starts               | No development build on the device.                                                              | `npm run ios -w apps/mobile`.                              |
| `hosted:db`: `initdb not found`                              | No Postgres binaries.                                                                            | `brew install postgresql@18` (ask the user first).         |
| `dev:hosted` exits: "Hosted mode refuses to start: X is set" | A provider key or proxy variable is in the environment; hosted mode never uses server-wide keys. | Unset it in the shell that starts the server.              |
| Every request returns 401 or redirects to `/sign-in`         | No session, or the sign-in provider variables are missing.                                       | Sign in; check `AUTH_PROVIDERS` and its client variables.  |
| `tsc` reports an error in a file nobody changed              | A stale `apps/desktop/tsconfig.tsbuildinfo`.                                                     | Delete it and run the typecheck again.                     |

## More

- Desktop: `apps/desktop/docs/development.md` (upstream's guide: configuration variables, debugging captures, smoke scripts) and `apps/desktop/AGENTS.md`.
- Phone: `apps/mobile/AGENTS.md` and `apps/mobile/docs/SETUP.md`.
- Website: `apps/website/README.md`.
- Web app: `docs/web-app/` (plan, workstreams, deploy checklist, owner tasks) and `apps/desktop/src/server/hosted/README.md` (the hosted modules and their contracts).
