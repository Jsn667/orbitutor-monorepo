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

## Where the data goes

| Command                                   | Learning data                                            | Keys                                             | Port |
| ----------------------------------------- | -------------------------------------------------------- | ------------------------------------------------ | ---- |
| `npm run dev` (desktop)                   | `apps/desktop/data/` (gitignored)                        | env, `.env.local`, then `apps/desktop/auth.json` | 3000 |
| `npm run dev:fresh -w apps/desktop`       | `apps/desktop/.fresh-data/`, wiped at each start         | none: a new user                                 | 3005 |
| `npm run desktop:sandbox -w apps/desktop` | a copy of the golden test data in the system temp folder | none                                             | 3008 |
| Installed `OrbiTutor.app`                 | `~/Library/Application Support/OrbiTutor/data`           | `auth.json` next to it                           | —    |

The Electron window of `npm run dev` keeps its own window state in `~/Library/Application Support/OrbiTutor-dev`, apart from the installed app. Use `dev:fresh` to test first-run or keyless behavior, and the sandbox to test against realistic data.

## Checks

From the root, through Nx: `npm run typecheck`, `npm run lint`, `npm test`, one package with `npx nx run <package>:<task>`, or only what your branch changed with `npx nx affected -t <task>`. The package names are `orbitutor` (desktop), `orbitutor-mobile`, `@orbitutor/website` and `@orbitutor/core`. The tests need no keys and no running server; some bind loopback ports, so a running dev server can get in the way.

## Problems and fixes

| Symptom                                                  | Cause                                                                       | Fix                                                        |
| -------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `dev: Node vX is older than v26 (.nvmrc)`                | No Nix and an old system Node.                                              | Step 1.                                                    |
| `GET /api/stt/token 503`, at page load (twice in dev)    | No `DEEPGRAM_API_KEY`. The page asks for a dictation token early; harmless. | Ignore it, or add the key (step 3).                        |
| `GET /api/stt/token 502` with "token grant failed (403)" | The Deepgram key's role is below Member.                                    | Use a key with the Member role or higher.                  |
| `[dev] warning: port 3000 is in use`                     | Another server holds the port, often the user's own dev server.             | Use that server, or ask the user before you stop it.       |
| Desktop errors about plugins, `.sdk/` or `core-plugins/` | Plugin setup is stale.                                                      | `npm run plugins:setup -w apps/desktop`, then start again. |
| A new `.env.local` value has no effect                   | Next reads `.env.local` only at start, and an env variable wins over it.    | Restart the desktop server; check `env` for the same name. |
| The phone app shows nothing after Metro starts           | No development build on the device.                                         | `npm run ios -w apps/mobile`.                              |

## More

- Desktop: `apps/desktop/docs/development.md` (upstream's guide: configuration variables, debugging captures, smoke scripts) and `apps/desktop/AGENTS.md`.
- Phone: `apps/mobile/AGENTS.md` and `apps/mobile/docs/SETUP.md`.
- Website: `apps/website/README.md`.
