# OrbiTutor monorepo

npm workspaces: `apps/desktop` (Next.js + Electron), `apps/mobile` (Expo), `apps/website` (Next.js on Cloudflare), `packages/core` (`@orbitutor/core`, the shared pure core). Read the `AGENTS.md` of the app you change; its rules apply there (the desktop's "No guessing" and Next.js notes, the phone's Expo, error-state, data-safety and commit rules).

- To install, start, check or stop the apps locally, follow `docs/DEVELOPMENT.md`.
- The web app is the desktop's server in hosted mode (`ORBITUTOR_HOSTED=1`), not a separate app. Its design is `docs/web-app/PLAN.md`; its local run is `docs/DEVELOPMENT.md` section 6 (`hosted:db`, `hosted:migrate`, `dev:hosted`, `hosted:smoke`, `e2e`); its rules are in `apps/desktop/AGENTS.md`.
- Work inside the Nix dev shell (`nix develop`). Install from the root with `npm ci`; never run `npm install` without `-w` for a dependency of one app.
- Import shared code as `@orbitutor/core` (the barrel) or `@orbitutor/core/<file>`. Never import across apps by relative path. Tests that need both apps (the golden tests that run the desktop's code next to the phone's, and the phone against the real desktop server) live in `packages/mobile-desktop-parity`, the only workspace that depends on both; `apps/mobile` does not depend on `apps/desktop`.
- `packages/core` stays pure: no `node:` import, no React, no DOM, no import from an app. The phone bundles it with Metro.
- A change to `packages/core` must pass the checks of both the desktop and the phone.
- Run checks through Turborepo from the root (`npm run typecheck`, `npm run lint`, `npm test`, or `npx turbo run <task> --filter=<package>`). The package names are `orbitutor` (desktop), `orbitutor-mobile`, `@orbitutor/website` and `@orbitutor/core`.
- Only the workflows in the root `.github/workflows` run. `apps/desktop/.github/workflows` keeps upstream's files unchanged: the desktop tests read them, and upstream syncs merge into them. Mirror a relevant upstream change into the root workflows by hand.
- Upstream LearnHarness syncs go through `npm run sync-upstream` (see `apps/mobile/docs/UPSTREAM-SYNC.md`).
- Commit subjects are Conventional Commits with the app as scope when it fits, for example `fix(mobile): …`, `feat(website): …`, `refactor(core): …`.
