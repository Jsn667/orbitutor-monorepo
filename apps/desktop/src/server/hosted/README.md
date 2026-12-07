# Hosted mode: foundations (WS0)

`ORBITUTOR_HOSTED=1` turns this Next server into the multi-user web app
(`docs/web-app/PLAN.md`). Unset, nothing here changes desktop behaviour.
Keep hosted logic in this folder, with thin hooks into existing files.

## Contracts

| Module | Exports |
|---|---|
| `mode.ts` | `isHosted()`: `process.env.ORBITUTOR_HOSTED === "1"`, read per call. |
| `user-context.ts` | `UserContext {userId, sessionId, epoch}`; `runAsUser(ctx, fn)`, `currentUser()`, `requireUser()` (throws with no context) on one `AsyncLocalStorage` anchored on `globalThis.__lhHostedUserContext`; `withUser(handler)` and `RouteHandler`: signature only, WS1 implements it. |
| `user-data.ts` | `interface UserData { stores; scratchDir; flush(): Promise<void>; dispose(): Promise<void> }`; `UserDataLoader = (userId) => Promise<UserData>`; `configureUserDataLoader(loader)`; `registerUserData(userId, data)`, `unregisterUserData(userId)` (no flush/dispose), `getLoadedUserData(userId)` (throws when not loaded), `ensureUserData(userId)` (loads once through the loader; concurrent callers share the load; failures are not cached). Registry on `globalThis.__lhHostedUserData`. WS2/WS3 supply the loader. |
| `active-stores.ts` | `interface Stores`, `desktopStores` (the fs adapters), `activeStores()`, `stores` (delegating). Re-exported by `src/server/stores.ts`. |
| `tenant.ts` | (WS5) `tenantGlobal(key, create)`: a registry's state, `globalThis[key]` on desktop, the current user's instance when hosted (no user throws); `tenantLocal(create)` for closure-held service state; `eachTenant(body)` re-enters every user with state (machine-wide callbacks); `tenantContext(userId)`, `dropTenantState(userId)`. Installs the agent layer's resolver (`src/agent/registry-scope.ts`). |
| `event-scope.ts` | (WS5) `ensureHostedEventScope()` installs `configureEventScope(() => currentUser()?.userId)` on the core bus; `deliverableTo(userId, event, meta)`; `MACHINE_WIDE_EVENTS` (empty: unscoped events reach no hosted client). |
| `user-runtime.ts` | (WS5) Lifecycle hooks for the loader / WS3: `initializeUserRuntime(ctx)` (create + start the user's plugin runtime at load) and `disposeUserRuntime(userId)` (abort the user's turns, jobs and extraction runs, dispose their plugin runtime, drop their registry state; call before flushing and unregistering their data). |
| `env.ts` | `HOSTED_ENV_VARS`, `HOSTED_TEST_ENV_VARS`, `requireEnv(name)`, `optionalEnv(name)`. The variables are documented in `apps/desktop/.env.hosted.example`. |

## Stores

`stores.<member>.<method>(…)` calls `activeStores()` on every call:

- desktop: `desktopStores`, the singletons in `src/store/`, exactly as before;
- hosted: `getLoadedUserData(requireUser().userId).stores`. No user context, or
  a user that is not loaded, throws. There is no fallback to the fs adapters.

References captured at import time (`plugins.ts`, route modules) therefore stay
correct. `Stores` members: `chatStore`, `graphStore`, `sourceOrganizationStore`,
`jobStore`, `settingsStore`, `themeStore`, `authStore`, `promptOverrideStore`
(the core ports), plus `customAuthStore`, `fileAccessSettingsStore`,
`renderSettingsStore`, `graphFormatStore` and `pluginRecordStores`, which group
the adapter functions server modules used to import from `src/store/`. A hosted
`Stores` must provide every member with the same method names.

No module outside `src/store/`, `active-stores.ts`, tests and CLI scripts
imports `src/store/*`. Modules that `stores.ts` reaches itself, or that did not
load `stores.ts` before, import `./hosted/active-stores.ts` directly: no import
cycle and no new boot side effects. In hosted mode the two import-time boot
steps that read user data are skipped: `syncCustomProvider()` in `stores.ts`
and `initAuthEnv()` in `keys.ts` (WS4 owns their hosted replacements).

Tests: `tests/helpers/in-memory-user-data.ts` is a test-only loader.

## Database

- `npm run hosted:db -w orbitutor`: Homebrew Postgres 18 cluster in
  `apps/desktop/.hosted-dev/pgdata` on `127.0.0.1:54329` (never a system
  service), roles `orbitutor_owner` (owns database `orbitutor`, runs
  migrations) and `orbitutor_app` (no BYPASSRLS; DML on the owner's tables by
  default privileges). Prints `DATABASE_URL` and `DATABASE_MIGRATION_URL`.
  `npm run hosted:db:stop` stops it; delete `.hosted-dev/` to reset.
- `npm run hosted:migrate -w orbitutor`: applies `apps/desktop/db/migrations/NNNN_name.sql`
  in order with `DATABASE_MIGRATION_URL`, one transaction each, recorded in
  `schema_migrations` (version, name, sha256 checksum). Editing an applied
  migration is refused: add a new file. `0000_init.sql` is a no-op.
- `apps/desktop/docker-compose.hosted.yml`: Postgres 17 (same port and roles),
  MinIO with bucket `orbitutor`, and the navikt mock OAuth2 server, for CI and
  Docker users.
- `npm run dev:hosted -w orbitutor`: `next dev` with `ORBITUTOR_HOSTED=1`,
  loading `apps/desktop/.env.hosted.local` (copy `.env.hosted.example`).

## Registries (WS5)

Every in-process registry keyed by chatId/jobId resolves its state through
`tenantGlobal` (server) or `registryState` (agent layer): turn runs and
failures, turn liveness, the wake pipeline's queues/steers/live agents (its
turn runner, respawn and plugin-recovery wiring stay process-wide), job
aborts, extraction runs and the audit lock, compaction, parked dismissals,
side-chat runs, plugin worker activity and worker-request admission pools.
In hosted mode another user's id is simply absent (404 at the routes, no
existence leak). Plugin runtimes are `Map<userId, Runtime>` on
`globalThis.__lhHostedPlugins`, with their package, state and data
directories under the user's `scratchDir`.

Machine-wide by design (no user data): the model catalog snapshot and
overlay, the custom-provider revision secret, the subscription-usage
`WeakSet`, the worker continuation `WeakMap`, the background-capture
`AsyncLocalStorage`. Desktop-only (subscriptions are out of web v1): the web
subscription owner/runtime and the ChatGPT/native subscription bridges.
