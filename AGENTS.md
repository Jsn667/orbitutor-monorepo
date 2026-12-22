# OrbiTutor monorepo

npm workspaces:

| Workspace                        | Package                            | What it is                                                                                                 |
| -------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `apps/desktop`                   | `orbitutor`                        | The desktop app: Electron shell, desktop-only features and a thin Next.js app that mounts the shared layer |
| `apps/web`                       | `@orbitutor/web`                   | The multi-user web app (Next.js on Fly): sign-in, Postgres, leases, encryption, uploads, account           |
| `apps/mobile`                    | `orbitutor-mobile`                 | The iPhone app (Expo)                                                                                      |
| `apps/website`                   | `@orbitutor/website`               | The static marketing site (Next.js on Cloudflare)                                                          |
| `packages/core`                  | `@orbitutor/core`                  | The shared pure core (the desktop, the web app and the phone)                                              |
| `packages/server`                | `@orbitutor/server`                | The shared Node app layer: agent and tools, services, fs stores, route handlers, prompts, plugin host      |
| `packages/ui`                    | `@orbitutor/ui`                    | The shared React app layer: components, page bodies, hooks, client lib, shared static files                |
| `packages/mobile-desktop-parity` | `@orbitutor/mobile-desktop-parity` | Tests that run the desktop's and the phone's code side by side                                             |

Read the `AGENTS.md` of the workspace you change; its rules apply there (the desktop's and the web app's "No guessing" and Next.js notes, the web app's hosted rules, the phone's Expo, error-state, data-safety and commit rules, the packages' boundaries).

- To install, start, check or stop the apps locally, follow `docs/DEVELOPMENT.md` (the web app: section 6).
- **Dependency direction.** Apps depend on packages, never on each other: `apps/desktop` and `apps/web` both use `@orbitutor/server`, `@orbitutor/ui` and `@orbitutor/core`; `@orbitutor/ui` uses `@orbitutor/server` for types only; `@orbitutor/server` uses `@orbitutor/core`. No package imports an app (lint: `scripts/eslint-package-boundaries.mjs`). An app changes shared behaviour only through the packages' hooks (`packages/server/HOOKS.md`), installed at boot.
- The desktop knows nothing about the web app: no web code, no `ORBITUTOR_HOSTED`, no import from `apps/web`. A desktop-only change does not rebuild or retest the web app, and the reverse holds too (`turbo.json`, `.github/workflows/ci.yml`).
- The web app's design is `docs/web-app/PLAN.md` (and `docs/web-app/RESTRUCTURE.md` for the workspace layout); its rules are in `apps/web/AGENTS.md`.
- Work inside the Nix dev shell (`nix develop`). Install from the root with `npm ci`; never run `npm install` without `-w` for a dependency of one app.
- Import shared code as `@orbitutor/core` (the barrel) or `@orbitutor/core/<file>`, and the app layer as `@orbitutor/server/<path>` and `@orbitutor/ui/<path>`. Never import across apps by relative path. Tests that need both apps (the golden tests that run the desktop's code next to the phone's, and the phone against the real desktop server) live in `packages/mobile-desktop-parity`, the only workspace that depends on both; `apps/mobile` does not depend on `apps/desktop`.
- `packages/core` stays pure: no `node:` import, no React, no DOM, no import from an app. The phone bundles it with Metro.
- A change to `packages/core` must pass the checks of the desktop, the web app and the phone. A change to `packages/server` or `packages/ui` must pass the checks of the package, the desktop and the web app.
- Run checks through Turborepo from the root (`npm run typecheck`, `npm run lint`, `npm test`, or `npx turbo run <task> --filter=<package>`). The package names are in the table above.
- Only the workflows in the root `.github/workflows` run. `apps/desktop/.github/workflows` keeps upstream's files unchanged: the desktop tests read them, and upstream syncs merge into them. Mirror a relevant upstream change into the root workflows by hand.
- Upstream LearnHarness syncs are paused (owner decision, 2026-12-07). `npm run sync-upstream` predates the split into `packages/server` and `packages/ui`: its path rules no longer match the layout. Do not run it; ask the owner before any upstream sync.
- Commit subjects are Conventional Commits with the app as scope when it fits, for example `fix(mobile): …`, `feat(website): …`, `refactor(core): …`.
- **Decisions.** Write a decision that crosses apps, or changes a boundary, a public interface or a security rule, as an ADR in `docs/adr/NNNN-title.md` (Context, Decision, Status, Consequences). Mark an old one "superseded"; do not delete it. App-only decisions can stay in the app's own log (for example `apps/mobile/docs/DECISIONS.md`).
- **Security.** The threat model is `.claude/claude-security-guidance.md`. Update it when a change adds an asset, an entry point or a trust boundary. Before the merge of a change that touches keys or tokens, sign-in, the phone gateway, Electron IPC, web routes or migrations, fetches or file tools, demos, CI, releases or dependencies, run the `security-auditor` agent (`.claude/agents/security-auditor.md`) on the branch. Its Bash is read-only through `.claude/hooks/read-only-bash.mjs` (tests: `node --test .claude/hooks/`). Claude Code runs that hook only after you trust this folder.
