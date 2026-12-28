# The web app's server code

This folder is the multi-user web app's own server code
(`docs/web-app/PLAN.md`). The shared packages (`@orbitutor/server`,
`@orbitutor/ui`) know nothing about the web app: this folder installs its
behaviour through their hooks (`packages/server/HOOKS.md`) — `app.ts`
(identity, folders), then `hooks.ts` — which `instrumentation.ts` runs
first, before any other package module loads. There is no mode switch: the
web app always installs them, and the desktop never does.

## Contracts

| Module | Exports |
|---|---|
| `app.ts` (D2) | `installWebApp()`: the app's identity (its package.json version) and folders (`configureAppInfo`, `configureAppPaths`); loads nothing that reads them. |
| `test-mode.ts` (D2) | `e2eBuild()` (the build-time `ORBITUTOR_E2E_BUILD`), `testModeAllowed(env)` (mock sign-in, the e2e model and model catalog origins: `ORBITUTOR_E2E=1` and not production or an e2e build), `testBuildAllowed(env)` (the fs blob driver and its upload route: not production, or an e2e build with `ORBITUTOR_E2E=1`). |
| `model-catalog-origin.ts` | `e2eModelCatalogOrigin(env)`: the e2e stack's fake pi.dev (`ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN`) for the manual model catalog refresh, only when `testModeAllowed`; `hooks.ts` installs it (`configureModelCatalogOrigin`). |
| `api-routes.ts` (D2) | `isServedApiPath`, `unservedApiRefusal`: the API this app serves (mounts.json `include` + `own`); proxy.ts answers 404 for any other /api path before the session check. |
| `stt-key.ts` (D2) | `savedSttKeyMissing`: the dictation route's 409 when the user saved no Deepgram key. |
| `user-context.ts` | `UserContext {userId, sessionId, epoch}`; `runAsUser(ctx, fn)`, `currentUser()`, `requireUser()` (throws with no context) on one `AsyncLocalStorage` anchored on `globalThis.__lhHostedUserContext`; `RouteHandler`. |
| `user-data.ts` | `interface UserData { stores; scratchDir; flush(): Promise<void>; dispose(): Promise<void> }`; `UserDataLoader = (userId) => Promise<UserData>`; `configureUserDataLoader(loader)`; `registerUserData(userId, data)`, `unregisterUserData(userId)` (no flush/dispose), `getLoadedUserData(userId)` (throws when not loaded), `ensureUserData(userId)` (loads once through the loader; concurrent callers share the load; failures are not cached). Registry on `globalThis.__lhHostedUserData`. WS2/WS3 supply the loader. |
| `hooks.ts` (D1) | `installHostedHooks()`: installs every hosted hook of the server package (stores, ownership gates, key source, models, model fetch, model catalog origin, registries, streams, turn hooks, drain refusal, upload intake, file access, plugin runtimes, capabilities, API request policy, demo browser). Tests: import `tests/helpers/hosted-hooks.ts` first (after `tests/helpers/app-basics.ts`, `--import`). |
| `index.ts` (D1) | The hosted surface `app/` may import (route wrapper, page reads, sign-in, uploads, account, health, capability map). |
| `active-stores.ts` | `activeStores()` (the user's loaded stores) and `hostedStoreScope`; re-exports the package's `Stores`, `desktopStores` and delegating `stores` (`@orbitutor/server/server/active-stores.ts`). |
| `models.ts` (D1) | Per-user Models collections (`configureHostedModels`, `evictHostedModels`, `hostedModelsSourceHook`), moved out of the package's `agent/models.ts`. |
| `file-access.ts`, `plugin-scope.ts`, `demo-checks.ts` (D1) | The hosted file-access policy, the per-user plugin scope and the demo-builder browser checks (moved from the package's `headless-hosted.ts`). |
| `tenant.ts` | (WS5) `tenantGlobal(key, create)`: a registry's state: the current user's instance (no user throws); `tenantLocal(create)` for closure-held service state; `eachTenant(body)` re-enters every user with state (machine-wide callbacks); `tenantContext(userId)`, `dropTenantState(userId)`. `hostedRegistryScope` is the package's registry scope (`registryState`/`registryLocal`/`eachRegistryScope`). |
| `event-scope.ts` | (WS5) `ensureHostedEventScope()` installs `configureEventScope(() => currentUser()?.userId)` on the core bus; `deliverableTo(userId, event, meta)`; `MACHINE_WIDE_EVENTS` (empty: unscoped events reach no hosted client). |
| `user-runtime.ts` | (WS5) Lifecycle hooks for the loader / WS3: `initializeUserRuntime(ctx)` (create + start the user's plugin runtime at load) and `disposeUserRuntime(userId)` (abort the user's turns, jobs and extraction runs, dispose their plugin runtime, drop their registry state; call before flushing and unregistering their data). |
| `env.ts` | `HOSTED_ENV_VARS`, `HOSTED_TEST_ENV_VARS`, `requireEnv(name)`, `optionalEnv(name)`. The variables are documented in `apps/web/.env.example`. |
| `with-user.ts` (WS1) | `withUser(handler)`: CSRF (403) → session row (401) → `ensureOwnership` (claims, loads) → `runAsUser` → handler → `flush()` for POST/PUT/PATCH/DELETE. Wraps every `app/api/**` handler except `app/api/auth/[...all]`. |
| `auth.ts` (WS1) | Better Auth instance (`getAuth()`, pg Pool on `DATABASE_URL`), `getSession(headers)` (database lookup on every call, no cookie cache), `requireSession()` for server components (redirects to `/sign-in`). |
| `auth-providers.ts` (WS1) | Provider registry → Better Auth `socialProviders` / `genericOAuth`; `AUTH_PROVIDERS` enables entries; `mock-oidc` only with `ORBITUTOR_E2E=1` outside production (`assertHostedAuthConfig`, run at boot from `instrumentation.ts`). |
| `no-login.ts` | Staging without sign-in: `noLoginEnabled(env)` (`ORBITUTOR_STAGING_NO_LOGIN=1`; throws unless `BETTER_AUTH_URL` is a loopback origin), `noLoginHostRefusal(headers)` (Host must be `BETTER_AUTH_URL`'s). When on, no provider is enabled and `getSession` (auth.ts) answers with the staging user (a real `"user"` row, created when missing). |
| `request-guards.ts` (WS1) | `SESSION_COOKIE_NAME` (`__Secure-better-auth.session_token`), `hasSessionCookie`, `hostedCsrfRefusal` (mutations need `Origin` = `BETTER_AUTH_URL`'s origin). |
| `callback-url.ts` (WS1) | `isSafeCallbackPath`: post-sign-in redirects are relative paths only. |
| `ownership.ts` (WS3) | `ensureOwnership(userId, request, {sessionId})` → owner (epoch, loaded data, headers) or a fly-replay/503 response; `routeToOwner(userId, request)` (cheap replay check, never claims); `withOwnerHeaders`, `onLeaseLost`. Leases: `lease.ts`; drain/eviction: `shutdown.ts`. |
| `account.ts` (WS11) | `handleAccountExport` (GET `/api/account/export`: streamed ZIP — manifest, account, key names only, `data/<table>.json` for `EXPORT_TABLES`, `files/<key>` for `u/<id>/`), `handleAccountDelete` (POST `/api/account/delete` `{confirm: <account email>}` → `{deleted: true}`), `deleteAccount(userId)` (revoke sessions → stop runtime → close write queue → one txn: `purge_enqueue_user` + `audit_record` + `DELETE FROM "user"` → drop cache/lease/scratch → purge), `runPendingPurges`, `kickPendingPurges`, `startPurgeSweeper` (boot should call it), `hashClientIp`. Tables `pending_purges`, `audit_log` (`0700`, no FK to `"user"`, functions only). `zip.ts`: the dependency-free streaming ZIP writer. |
| `boot.ts` (WS14) | `bootHosted()`, called once by `instrumentation.ts` when hosted: boot env checks, event scope, per-user Models, the Postgres user-data loader under the lease fence with the plugin-data restore, recovery and unload hooks, shared pool for uploads/account, SIGTERM drain, purge sweeper. |
| `lifecycle.ts` (WS14) | The ordered load (`withPluginRestore`, `onUserLoaded`) and unload (`userUnloadHooks`: dispose runtime → plugin sync → flush → *lease release* → secrets → scratch → unregister; lease lost skips sync and flush), `onQueueDead`, `stopDeletedUserWork` (account deletion). |
| `page-unavailable.ts` (WS15) | `pageUnavailableResponse(request, refusal)`: proxy.ts runs `ensureOwnership` for pages; a refusal is a 503 + `Retry-After`, and a navigation gets a minimal "OrbiTutor is busy. Retrying…" page with `<meta http-equiv="refresh">` (no client JS). Replays pass through. |
| `page-user.ts` (WS14) | `withPageUser(read)` / `optionalPageUser()` / `hostedSessionUser()` for server components: session (else `/sign-in`), `ensureOwnership`, `runAsUser`, memoized per render with React `cache`. |
| `sse.ts` (WS14) | `hostedSseResponse(userId, response)`: 15 s `: ping`, registered with the drain; `turnStreamResponse` for the chat stream route. |
| `capabilities.ts` | `hostedRouteRefusal(pathname, method)`, called by `proxy.ts` for the out-of-scope parts of mounted routes (out-of-scope routes are not mounted). WS7 owns it (WS1 left a stub). |

## Stores

`stores.<member>.<method>(…)` calls `activeStores()` on every call:

- the package default (the desktop's): `desktopStores`, the fs singletons;
- this app (`hostedStoreScope`): `getLoadedUserData(requireUser().userId).stores`. No user context, or
  a user that is not loaded, throws. There is no fallback to the fs adapters.

References captured at import time (`plugins.ts`, route modules) therefore stay
correct. `Stores` members: `chatStore`, `graphStore`, `sourceOrganizationStore`,
`jobStore`, `settingsStore`, `themeStore`, `authStore`, `promptOverrideStore`
(the core ports), plus `customAuthStore`, `fileAccessSettingsStore`,
`renderSettingsStore`, `graphFormatStore` and `pluginRecordStores`, which group
the adapter functions server modules used to import from `src/store/`. A hosted
`Stores` must provide every member with the same method names. `syncStore` (the Trash and the
sync, ADR 0005) is `noSyncStore` here: a delete is final and nothing syncs. It has no table.

No package module outside `src/store/`, `server/active-stores.ts`, tests and
CLI scripts imports `src/store/*`. Package modules that `stores.ts` reaches
itself, or that did not load `stores.ts` before, import
`server/active-stores.ts` directly: no import cycle and no new boot side
effects. In hosted mode the two import-time boot steps that read user data
are skipped through the hooks: `syncCustomProvider()` in `stores.ts`
(`StoreScope.perRequest`) and `initAuthEnv()` in `keys.ts`
(`KeySource.processEnv`). That is why `hooks.ts` must run first.

Tests: `tests/helpers/in-memory-user-data.ts` is a test-only loader.

## Database

- `npm run db -w @orbitutor/web`: Homebrew Postgres 18 cluster in
  `apps/web/.hosted-dev/pgdata` on `127.0.0.1:54329` (never a system
  service), roles `orbitutor_owner` (owns database `orbitutor`, runs
  migrations) and `orbitutor_app` (no BYPASSRLS; DML on the owner's tables by
  default privileges). Prints `DATABASE_URL` and `DATABASE_MIGRATION_URL`.
  `npm run db:stop -w @orbitutor/web` stops it; delete `.hosted-dev/` to reset.
- `npm run migrate -w @orbitutor/web`: applies `apps/web/db/migrations/NNNN_name.sql`
  in order with `DATABASE_MIGRATION_URL`, one transaction each, recorded in
  `schema_migrations` (version, name, sha256 checksum). Editing an applied
  migration is refused: add a new file. `0000_init.sql` is a no-op.
- `apps/web/docker-compose.hosted.yml`: Postgres 17 (same port and roles),
  MinIO with bucket `orbitutor`, and the navikt mock OAuth2 server, for CI and
  Docker users.
- `npm run dev -w @orbitutor/web`: `next dev`, loading
  `apps/web/.env.local` (copy `.env.example`, or run `npm run dev:web`).

## Authentication (WS1)

- Routes: Better Auth under `/api/auth/*` (`/sign-in/social` with
  `{provider, callbackURL}`, `/callback/<providerId>`, `/get-session`,
  `/sign-out`); the page `/sign-in`.
- The sign-in buttons are plain HTML forms (they work before hydration):
  `POST /api/auth/sign-in/start` (`sign-in-start.ts`) with `provider` and
  `callbackURL` (relative only) calls Better Auth's `/sign-in/social`
  server-side (state, PKCE, rate limit, cookies stay Better Auth's) and
  answers 302 to the IdP. Same-origin only (403); failures go back to
  `/sign-in?error=…`, which shows the failure.
- `proxy.ts` matches pages and `/api` (except `/api/uploads/*` and the
  streamed plugin document route, which must not have bodies buffered):
  `hostedRouteRefusal` → 404 for an /api path the app does not serve
  (`api-routes.ts`) → CSRF on mutating `/api` → API without a
  session cookie 401, pages without a valid session → `/sign-in` → the
  ownership step (`ensureOwnership`: replay, or claim and load, or 503).
- Cookies are always `Secure` (`useSecureCookies`), also over
  `http://127.0.0.1` in dev and e2e: browsers accept Secure cookies on
  localhost, so no non-secure exception is configured.
- Sign-in rate limit: 20 per 10 s per client IP (`fly-client-ip` only),
  stored in Postgres (`rateLimit`).
- Tables: `db/migrations/0010_better_auth.sql` (camelCase columns, no RLS);
  `0101_user_secrets_user_fk.sql` adds the `"user"` foreign keys to WS4's tables.

## Registries (WS5)

Every in-process registry keyed by chatId/jobId resolves its state through
the package's `registryState`/`registryLocal` (installed scope:
`hostedRegistryScope`): turn runs and
failures, turn liveness, the wake pipeline's queues/steers/live agents (its
turn runner, respawn and plugin-recovery wiring stay process-wide), job
aborts, extraction runs and the audit lock, compaction, parked dismissals,
side-chat runs, plugin worker activity and worker-request admission pools.
In hosted mode another user's id is simply absent (404 at the routes, no
existence leak). Plugin runtimes are `Map<userId, Runtime>` on
`globalThis.__lhScopedPlugins`, with their package, state and data
directories under the user's `scratchDir`.

Machine-wide by design (no user data): the model catalog snapshot and
overlay, the custom-provider revision secret, the subscription-usage
`WeakSet`, the worker continuation `WeakMap`, the background-capture
`AsyncLocalStorage`. Desktop-only (subscriptions are out of web v1): the web
subscription owner/runtime and the ChatGPT/native subscription bridges.
