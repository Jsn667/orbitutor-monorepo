# Restructure: shared app layer in packages, the web app in `apps/web`

**User decision (2026-12-07):** the web app must not live inside the desktop workspace. It gets its own workspace, `apps/web`. The static marketing site (`apps/website`) stays separate. The restructure happens **before** the PR.

## Decisions (2026-12-07, user)

- **Extract a shared library**, so `apps/web` never depends on `apps/desktop`. A desktop-only change does not rebuild the web app, and the reverse holds too.
- **Split it by runtime** into two packages (working names, rename freely):
  - `packages/server` (`@orbitutor/server`): Node code — agent and tools, server services, fs stores, route handlers, prompts, the plugin host and core plugins.
  - `packages/ui` (`@orbitutor/ui`): React code — components, page bodies, hooks and client lib.

  Lint enforces that `ui` never imports `server` runtime code (types only), and neither imports an app.

- **Upstream LearnHarness syncs are out of scope.** Ignore `scripts/sync-upstream.sh` and any merge-base concerns. Move files and rewrite imports freely, e.g. replace the desktop's `@/` alias with package-local imports.

This supersedes "apps/web depends on orbitutor" below: both apps depend on `@orbitutor/server`, `@orbitutor/ui` and `@orbitutor/core`, never on each other.

```
packages/core     pure core (unchanged)
packages/server   shared Node app layer
packages/ui       shared React app layer
apps/desktop      Electron shell + desktop-only pieces (phone gateway, auto-update, Claude Code
                  CLI, subscriptions, community plugins) + thin Next app (generated route mounts)
apps/web          web-only pieces (auth, leases, Postgres, encryption, uploads, account, web UI)
                  + thin Next app (generated route mounts)
apps/website      static site
```

## Target

```
apps/desktop   the desktop app (Next.js + Electron). Knows nothing about the web app.
               Exposes explicit extension points and an export surface.
apps/web       the multi-user web app (Next.js on Fly). Depends on `orbitutor` (desktop)
               as a workspace package and mounts its routes, pages and components.
               Owns everything web-specific.
apps/website   static marketing site (Cloudflare). Links to the web app.
packages/core  pure shared core (unchanged rules).
```

## Principles

1. **Dependency points one way:** `apps/web` → `apps/desktop` → `packages/core`. Desktop never imports web code, never reads `ORBITUTOR_HOSTED`, and contains no web logic.
2. **Desktop exposes extension points, not modes.** Each scattered `isHosted()` branch becomes a seam with a desktop default (today's behaviour) that `apps/web` replaces at boot. Seams that already exist:
   - `configureEventScope` (core)
   - the agent-layer registry scope (`src/agent/registry-scope.ts`)
   - `configureUserDataLoader`
   - the `confirmDurable` option on turns
   - the capabilities prop

   Others to add include: store resolution, key/model auth lookup, the file-access policy, per-user plugin runtimes, worker admission, and drain refusal. Names are chosen by the streams and documented in an export-surface file.

3. **Deliberate export surface.** `apps/web` imports desktop code only through `orbitutor`'s documented entry points (a `package.json` `exports` map or one barrel), never deep internals chosen ad hoc.
4. **Routes are mounted, not duplicated.** Each `apps/web/app/api/**/route.ts` re-exports the desktop handler wrapped in web's `withUser`, generated from the desktop's route inventory. A test fails if a desktop route is neither mounted nor explicitly excluded. Out-of-scope features are simply not mounted, rather than refused at runtime.
5. **Everything web-specific moves to `apps/web`:**
   - from `src/server/hosted/*`: sign-in, leases, ownership, shutdown, secrets/crypto, uploads, blobs, scratch, account, tenant, page-user, boot and lifecycle
   - `src/store/pg/*` and `db/migrations`
   - `components/hosted/*` and the sign-in page
   - the hosted tests and test helpers (`hosted-pg`, `hosted-session`)
   - the e2e harness and suites
   - the scripts (`hosted:db`, `hosted:migrate`, `hosted:smoke`, `hosted:dev-idp`, `dev:hosted`)
   - `Dockerfile.hosted`, `fly.toml` and `.env.hosted.example`

   CI and the deploy workflow are re-pointed to the new workspace.

6. **No behaviour change.** Every existing test, the smoke run and every e2e suite must pass at the end, with the same security properties. The desktop suite passes with no web code present.
7. **Docs** (`docs/DEVELOPMENT.md` §6, root and app `AGENTS.md`, `docs/web-app/*`) are updated to the new layout. `apps/web/AGENTS.md` gets the hosted rules now in `apps/desktop/AGENTS.md`.

## Known technical risks (spike first)

- **Path aliases:** desktop source imports through its own `@/` alias. When `apps/web` compiles desktop modules (`transpilePackages`), `@/` must resolve to `apps/desktop`. Candidate: `apps/web/tsconfig.json` maps `@/*` → `../desktop/*`, and web's own code uses relative imports or a different alias.
- **Next config the desktop relies on:**
  - `serverExternalPackages` / native modules (resvg, photon, pdfjs+skia)
  - `proxyClientMaxBodySize` and the plugin build steps (`plugins:build-core`, `plugins:build-authoring`)
  - `outputFileTracingRoot` and the standalone output

  These should be shared through an exported helper, not copied.

- **`instrumentation.ts` and `proxy.ts`:** web needs its own, composing desktop boot pieces with web boot.
- **Plugins:** core plugin bundles and the plugin host's file paths must resolve when the server's cwd is `apps/web`.
- **e2e reload loop:** two `next dev` instances with custom dist dirs rewrite the shared `tsconfig.json` / `next-env.d.ts`, and open pages reload. The new harness must not let any instance write shared tracked files. Candidates: separate per-instance project copies, or a production build run with `next start` plus an explicit e2e-only build flag that keeps mock-oidc refused in real production.

## Decisions (2026-12-07, user, after the spike)

- Packages are `@orbitutor/server` (`packages/server`) and `@orbitutor/ui` (`packages/ui`).
- **e2e runs production builds.** `npm run build:e2e -w @orbitutor/web` bakes `ORBITUTOR_E2E_BUILD=1` in at build time, and N standalone servers start from that one build. Mock sign-in needs `ORBITUTOR_E2E=1` **and** (not production, or the baked-in flag). In a normal production build the check compiles to always-false. CI keeps a test that the normal build refuses it.
- **Shared static files** live in `packages/ui/public`. A build step copies them into each app's `public/`, and CI checks the copies are in sync.

## Execution (every stream merges green: no intermediate merge may break the desktop, web or package tests)

Spike reference: branch `feat/web-app-ws20-spike` (merged). Its scaffolding (`packages/server/{next-config.ts,routes.json,scripts/mount-routes.mjs,src/resources.ts}`, `packages/ui/src/{providers.tsx,styles.css}`, the `apps/web` skeleton) is the starting point. Its copied files must become real moves (no duplicate source).

### Path contract (fixed up front so the parallel streams agree)

| From (`apps/desktop/…`)                                                 | To                                                                              | Imported as                                               |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `src/agent/**`                                                          | `packages/server/src/agent/**`                                                  | `@orbitutor/server/agent/…` (inside: `#server/agent/…`)   |
| `src/server/**` except `hosted/`                                        | `packages/server/src/server/**`                                                 | `@orbitutor/server/server/…`                              |
| `src/store/**` except `pg/`                                             | `packages/server/src/store/**`                                                  | `@orbitutor/server/store/…`                               |
| `config.ts`; `lib/` files only the server uses                          | `packages/server/src/…` (`config.ts`, `lib/…`)                                  | `@orbitutor/server/config.ts`, `@orbitutor/server/lib/…`  |
| route handler bodies (`app/api/**/route.ts`)                            | `packages/server/src/routes/**` + `routes.json`                                 | mounted by the generated `app/**/route.ts` in each app    |
| `components/**` except `components/hosted/*`                            | `packages/ui/src/components/**`                                                 | `@orbitutor/ui/components/…` (inside: `#ui/components/…`) |
| client `lib/` files                                                     | `packages/ui/src/lib/**`                                                        | `@orbitutor/ui/lib/…`                                     |
| page bodies from `app/**/page.tsx`; `app/globals.css` tokens; `public/` | `packages/ui/src/pages/**`, `packages/ui/src/styles.css`, `packages/ui/public/` | `@orbitutor/ui/pages/…`                                   |

Both packages export `"./*": "./src/*"`, plus named entries (`next-config`, `testing`). Desktop-only files (Electron, phone gateway, auto-update, Claude Code, subscriptions/ChatGPT, desktop access, community plugin install, packaging) stay in `apps/desktop`. Lint bans `ui` → `server` runtime imports (types are allowed), and bans either package importing an app.

### Phases and streams

- **Phase 1 (parallel), pure moves, no behaviour change:**
  - **A — server move:** `git mv` per the contract; codemod `@/src`, `@/lib` (server) and relative imports across the repo; fix every `process.cwd()` path to package-relative (`learner-image.ts`, `resize.ts`, `plugin-host.ts:330`, and any others); plugins, skills and the plugin build output into `packages/server`; `routes.json` plus handler modules plus the mount generator, with desktop's routes generated (pass-through); move the server tests to `packages/server/tests`, with shared helpers on the `./testing` entry. The existing `isHosted()` branches move unchanged; the hosted code in `apps/desktop/src/server/hosted` and `src/store/pg` keeps working via its imports.
  - **B — UI move:** `git mv` per the contract; codemod `@/components` and client `@/lib` imports; `styles.css` and tokens with `@source`; `packages/ui/public` plus the copy step and its sync check; extract the page bodies (`app/**/page.tsx` become thin); move the `.tsx` tests to `packages/ui/tests`; add the lint rule. `useHosted()`/capabilities stay as they are for now.
- **Phase 2 (parallel):**
  - **C — thin desktop:** `next.config` spreads `orbitutorNextConfig`; desktop `proxy.ts` and `instrumentation.ts`; re-point `build-server.mjs` and its curation to the new standalone layout; desktop-only modules and tests; `desktop:dist` and the desktop smoke scripts green.
  - **D1 — hooks:** replace every `isHosted()` / `ORBITUTOR_HOSTED` read in `packages/*` with the `configure…` hooks (groups 1–8 from the spike report: stores, keys and model fetch, registries, SSE wrap, turn hooks, file access, plugin runtimes, capabilities), with today's desktop behaviour as the default; UI group 10 becomes an `AppFacts` prop plus slots. The hosted code installs the hooks at boot from its current location, so hosted tests stay green. End state: `grep -r ORBITUTOR_HOSTED packages/` finds nothing.
- **Phase 3 (parallel):**
  - **D2 — apps/web:** move `src/server/hosted/*`, `src/store/pg/*`, `db/migrations`, `components/hosted/*`, the sign-in page, the hosted scripts, `Dockerfile.hosted`, `fly.toml` and `.env.hosted.example` to `apps/web`; generated mounts with `withUser`; web `proxy.ts` and `instrumentation.ts` (boot installs the hooks); layout and pages; `build:e2e` and the build-time mock gate; the hosted tests; `hosted:smoke` green. End state: `apps/desktop` has no hosted code, and `grep -ri hosted apps/desktop/src` finds only desktop meanings.
  - **E — harness, CI and docs:** move the e2e harness to `apps/web/e2e` running on `build:e2e` with N standalone instances; `route-cases` driven by `routes.json` plus web `mounts.json`; turbo pipelines; CI path filters per package (a desktop-only change skips the web jobs); `hosted.yml`, Docker and Fly re-pointed; `DEVELOPMENT.md` §6, root, desktop and web `AGENTS.md`, `docs/web-app/*`.
- **Final:** coordinator merge, then the full checks for every package, `hosted:smoke`, every e2e suite (no edits to the worktree during the run), `desktop:dist`, and the PR.

### Follow-ups from stream B (coordinator defaults)

- **`components/hosted/*` sits in `packages/ui` temporarily**, because shared components import it. D1 adds slots (onboarding, account menu) and an `AppFacts` prop; D2 then moves the hosted components to `apps/web`.
- **Desktop-only components moved with the rest:** the ChatGPT/subscription settings, the Claude Code UI and the update banner. D1's slots/capabilities let C move them back to `apps/desktop`. `packages/ui` should end with no desktop-only UI.
- **`upload-types.ts` and `notes-import-limits.ts` are pure, and both UI and server use them at runtime.** D1 moves them to `@orbitutor/core` (if pure) and drops the ui lint allow-list entry.
- **`tests/render-settings.test.tsx` has type errors** that were hidden before (it is excluded in the ui tsconfig). D1 fixes the test and removes the exclusion.
- **The streamdown `@source` glob** has matched nothing since the monorepo move. Left as is, so the CSS stays identical; a separate decision.
- **Docker:** `Dockerfile.hosted` must copy `packages/server` and `packages/ui` (stream E).
- **Tailwind scanning of plugin sources:** after stream A moves the plugins, `@source` must cover their new location (stream A or C).

### Follow-ups from stream A (coordinator defaults)

- **`allowApp` is temporary.** `packages/server` still imports `apps/desktop` in about 70 places: the hosted modules, desktop `package.json` (app version) and `electron/*.cjs`. D1 removes the hosted-module imports (hooks installed by the hosted code), and C removes the `package.json` and `electron/*.cjs` imports (an app-info hook plus desktop-only modules moved back). End of phase 2: `allowApp` is deleted from `scripts/eslint-package-boundaries.mjs`.
- **App version:** add `configureAppInfo({ version, homepage })` (stream C). Each app passes its version at boot. The web app reports the same product version as the desktop (one product version line) until a separate web versioning is decided. The Core plugin build keeps checking against that product version.
- **The plugin authoring kit stays in `apps/desktop`** (community plugins are a desktop feature).
- **Desktop-only server modules moved with the rest** (Claude Code, subscriptions/ChatGPT, desktop access, `web-subscriptions`). Stream C moves them back to `apps/desktop`, behind registration hooks in `packages/server`.
- **The spike's `apps/web` home page and the `data-root.ts` seam** are replaced or removed by D2.
- **Plugin READMEs and `skills/orbitutor-plugins/SKILL.md` link to `../../docs/…`.** Stream E fixes these links.
- **About 20 `.ts` tests that touch server code stayed in `apps/desktop`** (hosted, payload, plugin setup and build, plugin API reference). C and D2 re-home them with their code.

### Follow-ups from stream D1 (coordinator defaults; D2 applies them)

- **STT "no Deepgram key" reply** is chosen today by whether keys come from the environment. Make it an explicit hook installed by `apps/web`, not an inferred signal.
- **`AppFacts.app` and `user`** exist only for the spike's chat-list page. Remove them with that page.
- **Mode-named identifiers left in packages** (`lib/hosted-uploads.ts`, `hosted-uploads-probe.tsx`, the `__lhHostedPlugins` global): rename them to mode-free names (for example `uploads`, `__lhUserPlugins`), and update the test that reads the global.
- **Once all hosted code lives in `apps/web`**, drop the per-call `isHosted()` checks inside the hook implementations: `apps/web` always installs them, and desktop never does.
- **The registry scope no longer throws when it is unconfigured.** `apps/web` must install the hooks before any request; keep `tests/hosted-hooks.test.ts`'s ordering guard, re-homed to `apps/web`.

### Follow-ups from stream C (coordinator defaults)

- **`DESKTOP_APP_ROOT` in `packages/server/src/config.ts`** still names `apps/desktop` by path (default data folder, dev browser helper). Replace it with an app-paths hook (`configureAppPaths({ appRoot, dataDir, … })`) installed by each app. Desktop installs today's values in `installDesktopBasics()`. **D2 does this.**
- **Web app version:** `apps/web` gets its own `package.json` `version`, starting equal to the desktop's current version, and passes it to `configureAppInfo` at boot (D2). Versioning the two apps separately (release-please) comes after the PR.
- **Settings → General on the web:** hide the section when no slot fills it (D2).
- **Subscription and `claude-code` ids hard-coded in the packages** (core contracts, pricing, catalog, chat handler) are acceptable for now: they are contracts shared with the phone. Moving those special cases behind provider hooks is a post-PR follow-up.
- **CI still runs `npx electron --import tsx --test tests/pdf-native-render.test.ts …` from `apps/desktop`**, but those tests moved to `packages/server`. **E fixes this.**
- **The standalone desktop payload may carry docs, e2e and Docker files.** Compare against a pre-restructure build, and trim if it regressed (E, with C's `build-server.mjs` curation).
- **`desktop:dist` needs Xcode (`actool`)** and was not run end to end here; CI covers it on the mac runner.
