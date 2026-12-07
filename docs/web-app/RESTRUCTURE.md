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
