# OrbiTutor on the web — implementation plan

> **Layout update (2026-12-07):** the web app is no longer a hosted mode of `apps/desktop`. It is its own workspace, `apps/web` (`@orbitutor/web`), on the shared app layer `packages/server` and `packages/ui`; see `RESTRUCTURE.md`. The design below is unchanged, but its paths are the pre-restructure ones: `apps/desktop/src/server/hosted/*`, `src/store/pg/*`, `db/migrations`, `components/hosted/*`, the sign-in page, the hosted scripts, `e2e/`, `Dockerfile.hosted` and `fly.toml` now live in `apps/web` (the scripts are `db`, `migrate`, `smoke`, `dev-idp` and `dev` there, run with `-w @orbitutor/web`), and the shared code under `apps/desktop/src`, `components` and `lib` lives in the packages. The e2e harness runs N standalone servers of one `build:e2e` build instead of two `next dev` instances.

## Context

OrbiTutor runs only as a desktop app (Next.js server wrapped by Electron) and a phone app that pairs with the desktop. The user wants OrbiTutor on the web: sign in with OAuth (Google now; Apple/Facebook/etc. later as config), land straight in a ChatGPT-like chat with the tutor, with feature parity with desktop (knowledge graph, settings, practice, plan, side questions, plugins, dictation…). Work is split into independent workstreams for parallel implementation agents, then dedicated agents test end to end that login is secure and fast.

Exploration found the desktop is already a full Next.js app: every model call, tool and store runs in its Node server; Electron is a thin wrapper (`window.lh`, already feature-detected by components). So the web app is a **hosted mode of `apps/desktop`**, not a rebuild. The marketing site (`apps/website`, Cloudflare Workers, strict CSP, no client JS) only gains plain links.

## Decisions (made with the user)

| Topic         | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture  | Hosted mode of `apps/desktop` (`ORBITUTOR_HOSTED=1`) at `app.orbitutor.com`; desktop behaviour unchanged when the flag is off                                                                                                                                                                                                                                                                                                                                                 |
| Auth          | Better Auth, Postgres adapter, DB sessions; provider registry so new providers are config entries; Google only enabled                                                                                                                                                                                                                                                                                                                                                        |
| Model billing | BYOK — per-user keys, envelope-encrypted in Postgres; **or** user's ChatGPT subscription                                                                                                                                                                                                                                                                                                                                                                                      |
| Hosting       | Fly.io Node machines (stateless), managed Postgres (same region), Cloudflare R2 for blobs                                                                                                                                                                                                                                                                                                                                                                                     |
| Durability    | All user data in Postgres/R2, never on machine disks. Per-user **lease + `fly-replay`** pins a user to one machine; that machine loads the user's data into memory (sync ports unchanged), streams every write to Postgres, and every mutating response / finished turn / settled job **awaits a confirmed flush**. Machine loss ⇒ another machine takes the lease within ~30 s, loses at most in-flight mid-turn writes (already recoverable via write-ahead + liveness TTL) |
| Onboarding    | One screen: choose provider → paste key (auto-fill Strong/Cheap/Vision with that provider's recommended models, editable later) **or** connect ChatGPT subscription → land in `/chat/new`                                                                                                                                                                                                                                                                                     |
| Web v1 scope  | Includes core plugins, custom OpenAI-compatible endpoint (SSRF-hardened), demo-builder browser checks (Chromium in image), Deepgram dictation (BYOK)                                                                                                                                                                                                                                                                                                                          |
| Out of v1     | Claude Code CLI provider, Copilot/xAI subscriptions, community plugins from disk, phone gateway, auto-update, phone sync to hosted                                                                                                                                                                                                                                                                                                                                            |

Why not async ports: storage ports (`packages/core/src/ports.ts`) are synchronous; going async = 239 call sites in 43 files + ~1,114 in tests + ripple through `core/graph.ts`/`graph-deletion.ts` + mobile SQLite refactor. Live agent steering/SSE need user→machine pinning regardless. The chosen design keeps ports, core and mobile untouched.

## Architecture

```
browser ──HTTPS──> Fly proxy ──> any machine ──proxy.ts: session cookie? lease owner? ─fly-replay─> owner machine
                                                                                         │
 owner machine: withUser(session→lease→ensureUserData→runAsUser(AsyncLocalStorage)→handler→flush)
   stores (sync, in-memory UserData) ──ordered write-behind, epoch-fenced──> Postgres (RLS by user_id)
   blobs (images, uploads, plugin files, exports) ─────────────────────────> R2  (u/<userId>/…)
   pi-ai engines: authContext.env() = current user's decrypted keys (never process.env)
```

## Workstreams

Legend: **[CP]** critical path · **[D1]** can start day one · each stream lists files it **owns** (single owner per shared file).

### WS0 — Foundations & contracts [CP][D1] (lands first, small)

- Owns: new `apps/desktop/src/server/hosted/{mode,user-context,env,user-data}.ts`; `src/server/stores.ts`; rerouting the 14 files that import `src/store/*` directly (`keys.ts`, `plugins.ts`, `plugin-host.ts`, `model-catalog.ts`, `custom-provider*.ts`, `theme-boot.ts`, `file-access.ts`, …) through `stores.ts`; `docker-compose.hosted.yml` (postgres:17, minio + bucket init, `ghcr.io/navikt/mock-oauth2-server`); `.env.hosted.example`; `db/migrations/` runner; `npm run dev:hosted -w orbitutor`.
- Contracts: `isHosted()`; `UserContext {userId, sessionId, epoch}`; `runAsUser(ctx, fn)` / `currentUser()` / `requireUser()` on a `globalThis` AsyncLocalStorage (pattern: `src/agent/background-capture.ts:144`); `activeStores()`; `stores` becomes delegating objects calling `activeStores()` per method; `interface UserData { stores; scratchDir; flush(); dispose() }`; `ensureUserData(userId)` (impl WS2/WS3); `withUser(handler)` (impl WS1).
- Accept: desktop checks byte-identical green (`npx turbo run typecheck test lint --filter=orbitutor`); hosted store access with no user context throws.

### WS1 — Authentication (Better Auth) [CP] (after WS0)

- Owns: `src/server/hosted/auth.ts`, `src/server/hosted/auth-providers.ts` (registry: `{id, kind: "google"|"apple"|"facebook"|"oidc", clientIdEnv, clientSecretEnv, scopes, enabled}` → Better Auth `socialProviders` / `genericOAuth`), `app/api/auth/[...all]/route.ts`, `app/sign-in/page.tsx` (server-rendered buttons from registry), hosted branch of `proxy.ts` (matcher widened to pages; optimistic cookie check → `/sign-in`; hook for WS3 replay) keeping `src/server/desktop-access.ts` for desktop, `withUser` + `requireSession()`, wrapping all 47 `app/api/**/route.ts` (codemod, one route group per commit).
- Settings: DB sessions + ~5 min `cookieCache`; `__Secure-` cookies, HttpOnly, SameSite=Lax; session rotated on sign-in; `trustedOrigins=[BETTER_AUTH_URL]`; `rateLimit` storage `database`; `callbackURL` relative-only; keep Origin/`Sec-Fetch-Site` CSRF check on mutating `/api`. `mock-oidc` provider only when `ORBITUTOR_E2E=1 && NODE_ENV!=="production"` (boot assertion).
- Read first: `node_modules/next/dist/docs/01-app/02-guides/authentication.md`, `…/file-conventions/proxy.md`.
- Accept: mock-OIDC sign-in lands on `/chat/new`; every `/api` route 401s without session; desktop unchanged.

### WS2 — Postgres adapters + in-memory user cache [CP] (after WS0; 2 agents)

- Owns `src/store/pg/*` + data-table migrations. **2a**: ChatStore (whole-record upsert; image snapshots → R2 via WS6 interface; base64 image parts in messages → R2 refs inside adapter only), JobStore, plugin agent/task record stores. **2b**: GraphStore (append tables with `seq`; rewrite op `ports.ts:150-162` = transactional delete+reinsert), sources, positions, SourceOrganizationStore, SettingsStore, ThemeStore, PromptOverrideStore, render-settings/format meta.
- Loader `load(userId)`, ordered per-user write-behind queue with epoch fencing, `flush()`.
- Refactor existing store tests (`settings-store.test.ts`, `chat-store-events.test.ts`, `store-writes-atomic.test.ts`, …) into an adapter-parameterized contract suite run against fs and pg.
- Accept: contract suite green for both; golden fixtures (`tests/fixtures/golden-data`) round-trip through pg exactly.

### WS3 — Leases, fly-replay, drain, recovery [CP] (after WS0; integrates WS2)

- Owns `src/server/hosted/{lease,shutdown}.ts`, `app/api/healthz/route.ts`, per-user recovery hook (move `instrumentation.ts` boot recovery to user-load time when hosted), idle eviction (15 min), loaded-user cap per machine.
- `user_leases(user_id, machine_id, epoch, expires_at)`: claim on first request, renew 10 s, TTL 30 s, ownership cached ~5 s; non-owner responds `fly-replay: instance=<id>`; every write txn checks epoch (stale ⇒ drop cache, abort runs). SIGTERM: stop new turns, await turns ≤ `kill_timeout`, flush, release.
- Spike first: `fly-replay` body-size limit and SSE behaviour (large bodies go via presigned R2).
- Accept: 2 local instances behind a replay-honouring test router serve one user from one owner; killing owner ⇒ takeover ≤30 s, no flushed data lost; stale-epoch write rejected.

### WS4 — Per-user secrets, BYOK, custom endpoint (after WS0)

- Owns `src/server/hosted/crypto.ts`, pg AuthStore, hosted branch of `src/server/keys.ts` (no `process.env` reflection; `keyValue()` from user context), `piModels()` in `src/agent/models.ts` built with pi-ai `createModels({authContext})` whose `env()` reads the user's keys and `fileExists()` returns false, `openRouterApiKey()`, `app/api/stt/token`, key lookups in `src/agent/tools/web.ts`; boot refuses if any `AUTH_PROVIDER_ENV_VARS` (from `@orbitutor/core/auth-keys`) or `HTTP(S)_PROXY` is set.
- Custom endpoint: per-user Models collection (not the shared `syncCustomProvider()` registration), requests via `ProviderRequestOptions.fetch = safeFetch` (`src/agent/tools/safe-fetch.ts`), `custom-provider-http.ts` stops allowing loopback/private ranges in hosted mode.
- Envelope encryption: per-user 32-byte DEK wrapped by `ORBITUTOR_KEK_V<n>` (AES-256-GCM, `kek_version`); secrets AES-256-GCM with AAD `user_id||name`; decrypted only into memory; API returns `maskKey` only; re-wrap script for rotation.
- Accept: no plaintext key in a DB dump; two users interleaving turns against a fake provider that echoes the key header never cross; custom endpoint to `127.0.0.1`/`169.254.169.254`/private ranges refused.

### WS5 — Tenant isolation of in-process registries (after WS0)

- Owns `packages/core/src/events.ts` (pure `configureEventScope(() => string|undefined)`; `emit` stamps scope, `subscribe` filters — must pass core, desktop **and mobile** checks), `src/server/events-stream.ts` (filter by user), registries in `turn-runs.ts`, `turn-liveness.ts`, `jobs.ts`, `compaction.ts`, `dismissal-park.ts`, `side-chat.ts`, `subagents/extraction.ts`, `aborts.ts` (key by `userId:chatId` or ownership check via `activeStores().chatStore.getChat`), `src/server/plugins.ts` (`__lhPlugins` → `Map<userId, Runtime>`, created on load, disposed on evict), `worker-request-admission.ts` (per-user fairness), `app/api/activity/*`.
- Accept: B cannot attach to A's `/api/chats/<id>/stream`, receive A's `/api/events`, or abort A's jobs (unit + integration tests).

### WS6 — R2 blobs, uploads, file scope, plugin storage (after WS0)

- Owns `src/server/hosted/blobs.ts` (S3 client; R2 or MinIO), `app/api/uploads/{presign,finalize}/route.ts` (presigned PUT ≤5 min with content-length bounds → size/MIME/magic-byte/sha256 check → `uploads` row), content-addressed image snapshots, per-user scratch dir materialized from R2 on demand, hosted policy in `src/server/file-access.ts` / `src/agent/tools/fs-shared.ts` (only root = user scratch; never `homedir`), attachment UI without `window.lh` (`components/attach-files-button.tsx`, `components/file-path-drop-zone.tsx`) → upload then pass scratch path, notes-import route.
- **Core plugins**: per-user plugin `dataDirectory` in scratch, synced to R2 `u/<id>/plugins/<pluginId>/` after each plugin backend call (awaited, like flush) and on evict; restored on load.
- Accept: uploaded PDF readable by `pdf` tools and extraction; `read("/etc/passwd")` and `../` refused; oversized upload rejected; flashcards survive machine takeover.

### WS7 — Hosted capability gating [D1]

- Owns `src/server/hosted/capabilities.ts` (served to the client as a prop or `app/api/capabilities`), hosted refusals in `app/api/claude-code/*`, Copilot/xAI parts of `app/api/subscriptions/*`, community plugin install routes, phone gateway, auto-update; hide matching sections in `components/settings/*`.
- Accept: each out-of-scope route 404/403 when hosted; no dead controls in the UI.

### WS8 — ChatGPT subscription on the web (after WS0, WS4) — **spike gate**

- Problem: desktop ChatGPT login (`electron/chatgpt.cjs:264-343`) uses PKCE with a **loopback redirect** (`http://127.0.0.1:<port>/auth/callback`) on the Codex public client; a hosted server cannot receive it, and the redirect URI cannot be re-registered.
- Spike (report before building): (1) does OpenAI's device-code auth work for this client (pi-ai / Codex CLI)? (2) else a "paste the final redirect URL" flow (user copies the failed `127.0.0.1` URL into the page; server validates `state`, exchanges code with stored verifier); (3) OpenAI terms for using subscription tokens from a third-party server. Stop and ask the user with findings.
- Build: credentials stored via WS4 crypto as a pi-ai `OAuthCredential` in a per-user `CredentialStore` (refresh inside `modify`); reuse `src/server/web-subscriptions.ts` logic minus its file store.
- Accept: user connects subscription from onboarding, sends a turn on `openai-codex` models; tokens encrypted at rest; disconnect revokes and deletes.

### WS9 — Demo builder browser checks in the cloud (after WS0, WS6)

- Owns hosted path of `src/agent/subagents/headless.ts`: Chromium installed in the image (`puppeteer-core` executable path via env), sandboxed (separate low-privilege user, `--no-sandbox` forbidden, network egress for the page blocked except `data:`/scratch files), per-machine concurrency cap and timeout.
- Accept: demo job validates a generated demo in the container; a demo that fetches `http://169.254.169.254` is blocked.

### WS10 — Web UX & onboarding (day one on stubs; wires to WS1/WS4/WS7/WS8/WS11)

- Owns: sign-in page visuals; hosted `/` → `/chat/new` (ChatGPT-like: composer focused on arrival, and since 2026-12-23 with the due list and the study days of the desktop's home screen); new `components/hosted/onboarding.tsx` replacing the `components/home.tsx:53-59` gate when hosted: provider picker → paste key (validate with `validateKeyShape`, then a cheap live probe) → auto-fill the 3 slots from a per-provider recommended-models table (new `packages/core/src/recommended-models.ts`, pure), or "Connect ChatGPT" (WS8); account menu in `components/sidebar*.tsx` (avatar, sign out, export, delete with typed confirmation); responsive layout down to phone width.
- Accept: first-time user from Google consent to typing in a chat in ≤3 screens; returning user lands in `/chat/new` with sidebar history.

### WS11 — Account lifecycle (after WS1, WS2, WS6)

- Owns `app/api/account/{export,delete}/route.ts`, `audit_log` writer. Export = streamed zip of JSON + R2 objects (`u/<id>/exports/`, 7-day lifecycle). Delete = revoke sessions → `DELETE FROM "user"` (cascade) → release lease, drop cache → R2 prefix purge via `pending_purges` retry job.
- Accept: after delete, zero rows/objects for the user; old cookie → 401.

### WS12 — Infra & deploy [D1]

- Owns `apps/desktop/Dockerfile.hosted` (Next standalone, `plugins:build-core`, resvg/photon/skia, Chromium), `apps/desktop/fly.toml` (`kill_timeout`, `/api/healthz`, `release_command` migrations, ≥2 machines, same region as Postgres), R2 bucket + CORS (only `https://app.orbitutor.com`), `.github/workflows/hosted.yml` (build → migrate ephemeral PG → Playwright → deploy behind manual-approval env, mirroring `website.yml`), add path filter/job in `.github/workflows/ci.yml`, Postgres backups + PITR. Website: plain `<a href="https://app.orbitutor.com/sign-in">` "Sign in" / "Use on the web" in `apps/website/app/page.tsx` (no JS, CSP unaffected; update `apps/website/tests/site.test.ts`).
- Accept: `fly deploy` to a staging app passes healthz; website tests green.

### WS13 — Security & e2e test agents [D1 harness; gate at end] (testing-only, no product code)

- Owns `apps/desktop/e2e/` (Playwright), `docker-compose.e2e.yml` profile (Postgres, MinIO, mock-oauth2-server, **2 app instances + replay router**), scripted fake model from `tests/helpers/fake-openai-provider.ts` as the BYOK endpoint.
- **Auth security**: `state` + PKCE present; tampered state / replayed code rejected; cookie flags (HttpOnly, Secure, SameSite=Lax, `__Secure-`); session fixation (id changes across login); CSRF (cross-origin and missing-Origin mutations → 403); open redirect (`callbackURL=https://evil`, `//evil`, `/\evil` refused); sign-out invalidates server-side (old cookie → 401); sign-in rate limit → 429; expired session → `/sign-in`; mock-oidc disabled in prod build.
- **Tenant isolation matrix**: user A against every `app/api/**` route (list generated from the filesystem so new routes are covered) using B's ids — chats, side-chats, images, jobs, graph, sources, keys, themes, uploads, plugin routes, stream/events SSE, presigned-URL tampering → 403/404, never B's data.
- **At rest**: DB dump has no plaintext key; R2 objects unguessable/unreachable cross-user.
- **Failover**: kill owner mid-session → takeover, no confirmed data lost.
- **Performance budgets** (local stack, warm; CI asserts p95):

| Measure                                            | Budget      |
| -------------------------------------------------- | ----------- |
| Sign-in click → `/chat/new` interactive (mock IdP) | p95 < 1.5 s |
| `/chat/new` TTFB (returning user)                  | < 300 ms    |
| User data load on lease claim (1 MB user)          | < 300 ms    |
| First streamed token after send (fake model)       | < 500 ms    |
| Authenticated API p95                              | < 100 ms    |

## Postgres schema (all app tables: `user_id … REFERENCES "user"(id) ON DELETE CASCADE`, RLS `USING (user_id = current_setting('app.user_id'))` with `SET LOCAL` per txn; app role lacks BYPASSRLS; migrations run as owner role)

- Better Auth: `user`, `session`, `account`, `verification`, `rateLimit`.
- `user_leases(user_id PK, machine_id, epoch, expires_at)` · `user_deks(user_id PK, kek_version, wrapped_dek)` · `user_secrets(user_id, name, ciphertext, nonce)` PK(user_id,name)
- `settings(user_id PK, record jsonb)` · `chats(user_id, id, kind, title, record jsonb, created_at, updated_at)` PK(user_id,id), idx(user_id, updated_at desc) · `chat_images(user_id, chat_id, snapshot_id, mime, w, h, r2_key)`
- `graph_nodes|graph_chains|graph_checkpoints|graph_coverage(user_id, seq bigserial, node_id, json)` idx(user_id,seq) (mirrors `apps/mobile/src/store/schema.ts`) · `graph_sources` · `graph_positions` · `graph_meta(user_id, key, json)`
- `jobs(user_id, id, chat_id, tool_call_id, kind, record jsonb, …)` · `themes` · `prompt_overrides` · `plugin_agent_records|plugin_task_records(user_id, plugin_id, id, json)` · `uploads` · `pending_purges` · `audit_log`
- R2: `u/<userId>/img/<sha256>`, `u/<userId>/uploads/<id>/<name>`, `u/<userId>/plugins/<pluginId>/<path>`, `u/<userId>/exports/<id>.zip`.
- Env: `ORBITUTOR_HOSTED`, `DATABASE_URL`, `DATABASE_MIGRATION_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `AUTH_PROVIDERS=google`, `GOOGLE_CLIENT_ID/SECRET`, `ORBITUTOR_KEK_V1`, `ORBITUTOR_KEK_ACTIVE`, `R2_ENDPOINT/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY`, `ORBITUTOR_SCRATCH_DIR`, `LH_DATA_DIR` (scratch caches), `PUPPETEER_EXECUTABLE_PATH`; test-only `ORBITUTOR_E2E`, `MOCK_OIDC_ISSUER`.

## Execution plan (after approval)

1. Copy this plan into the repo as `docs/web-app/PLAN.md` (+ one `docs/web-app/ws-XX.md` brief per workstream with owned files, contracts, acceptance) on a new branch `feat/web-app` from `main`.
2. **Wave 0**: WS0 (1 agent). In parallel: WS7, WS12, WS13 harness, WS10 on stubs, WS4 crypto module, WS8 spike, WS3 fly-replay spike.
3. **Wave 1** (after WS0 merges): WS1, WS2a, WS2b, WS3, WS4, WS5, WS6 — each an implementation agent in its own git worktree (`isolation: "worktree"`), branch `feat/web-app-wsNN`, ≤ ~8 concurrent.
4. **Wave 2**: WS8 build (if spike approved), WS9, WS10 wiring, WS11.
5. **Wave 3 — test agents only**: WS13 agents (auth security, tenant isolation, perf/failover) run against the integrated branch; failures go back to the owning stream's agent; repeat until green.
6. Agent rules: read root + `apps/desktop/AGENTS.md`; follow "No guessing" — any ambiguous design point is **reported back to me and relayed to the user**, not guessed; Conventional Commits (`feat(desktop): …`, `refactor(core): …`); never touch real data dirs (temp `LH_DATA_DIR`); no real model calls (fake provider); `packages/core` edits pass desktop + mobile checks.
7. I merge each stream into `feat/web-app` after its checks pass and review the diff; no pushes/PRs/deploys without asking.

## Verification

- Per stream: `npx turbo run typecheck lint test --filter=orbitutor` (plus `--filter=orbitutor-mobile --filter=@orbitutor/core` for core changes, `--filter=@orbitutor/website` for website).
- Integrated: `docker compose -f apps/desktop/docker-compose.e2e.yml up`, `npm run dev:hosted -w orbitutor`, sign in through mock OIDC, onboard with the fake-model key, chat, check graph extraction, settings, practice, plugins, dictation token, export, delete.
- `npx playwright test` in `apps/desktop/e2e` — all security, isolation, failover and performance suites green.
- Desktop regression: the existing desktop suite and `npm run test:phone-integration` stay green with `ORBITUTOR_HOSTED` unset.
- Staging: `fly deploy` to a staging app with a real Google OAuth client (test users) before production.

## Risks / open items

- ChatGPT-subscription feasibility and terms (WS8 gate).
- Upstream LearnHarness merges: keep hosted logic under `src/server/hosted/` with thin hooks; conflicts expected in `stores.ts`, route wrappers, `keys.ts`, `models.ts`, `plugins.ts`, registries.
- Plugin R2 mirror latency/consistency; Chromium sandboxing in a container; memory per loaded user (cap + eviction).
- `getProviderEnvValue` in pi-ai still falls back to `process.env` for region/proxy — boot env scrub mitigates.

## Decisions log (after Wave 0)

- **ChatGPT subscription (WS8):** deferred. Launch with BYOK only; the onboarding shows ChatGPT as "Coming soon". The user submits OpenAI's Sign in with ChatGPT interest form for hosted plan usage. Never ship Codex CLI device code or the paste-URL flow. See `spikes/ws08-chatgpt.md`.
- **fly-replay (WS3):** binding constraints in `spikes/ws03-fly-replay.md` (`boot_id`, 1 MB replay limit → presigned uploads, upload routes outside the `proxy.ts` matcher, 15 s SSE keepalive).
- **Session checks:** no Better Auth `cookieCache`. Every authenticated request validates the session row (indexed lookup), so sign-out and expiry take effect immediately.
- **Client IP for rate limiting:** read only `fly-client-ip` (set by Fly's proxy). Ignore `X-Forwarded-For`. Locally and in e2e, the replay router sets `fly-client-ip`.
- **RLS:** every policy uses `current_setting('app.user_id', true)`, so an unset value matches no rows. Policies are named `<table>_own_rows`. Every app table has `REFERENCES "user"(id) ON DELETE CASCADE`. WS1 adds the foreign key to `user_deks` and `user_secrets` once the Better Auth tables exist.
- **Exports in R2:** keys are `exports/<userId>/<id>.zip`, because R2 lifecycle rules match from the bucket root. Everything else stays under `u/<userId>/…`.
- **Two dev instances:** `next.config.ts` reads `ORBITUTOR_NEXT_DIST_DIR` (owned by WS3, for the e2e stack).
- **Migrations in the image:** `hosted:migrate` is plain Node (`scripts/hosted-migrate.mjs`). WS12 makes sure it, `pg` and `db/migrations` ship in the standalone payload.
- **Known local failures:** two tests in `tests/model-catalog.test.ts` fail on this machine because a real `claude` CLI is installed. They are not regressions.

## Decisions log (after Wave 1) — coordinator defaults, user may override

- **Auth:** sign-in rate limit 20 per 10 s per IP; Better Auth's default sessions (7 days, refreshed daily); after sign-in users always land on `/chat/new`; Better Auth 1.7 social routes (`/api/auth/sign-in/social`, `/api/auth/callback/<id>`).
- **Start page (owner, 2026-12-23):** the web app keeps no home screen. `/chat/new` shows the due list and the study days in both modes (the fact `newSessionIsHome`), and the sidebar's "Due practice" row opens it.
- **Storage:** record columns use `json` (not `jsonb`) with lz4 compression, because jsonb reorders keys and rejects `\u0000`. Missing image blob at load → that chat is unreadable but deletable. Blob garbage collection is deferred (blobs are purged with the account).
- **Uploads:** PDF, PNG, JPEG, GIF, WebP plus the notes-import text types; 25 MB per file; referenced as `~/uploads/<id>/<name>`; no folder upload in hosted mode.
- **Leases:** loaded-user cap 100 per machine (revisit after measuring memory per user). `ORBITUTOR_KILL_TIMEOUT_S` = 300, to match fly.toml. Without `FLY_MACHINE_ID`: `local-<hostname>` in dev, refused in production.
- **Hosted providers:** only plain-key providers from `AUTH_PROVIDER_KEYS`. No Bedrock, Vertex, Azure, Cloudflare or other machine-credential providers.
- **Capabilities UI:** out-of-scope rows are hidden, not disabled. ChatGPT shows a muted "Coming soon" label. The refusal body is "Not available in the web app."
- **Events:** `MACHINE_WIDE_EVENTS` stays empty (unscoped events reach no hosted client).
- **WS14 added:** hosted integration (wires the streams together), on the critical path before WS13's suites can run.

## Decisions log (Wave 3, user)

- **Draining machine, request for a user it doesn't own:** 503 + `Retry-After: 2` (no `fly-replay: elsewhere`).
- **Busy wording:** one message for every busy 503, "OrbiTutor is busy. Retrying…". Clients retry automatically and show it only if retries keep failing.
- **SSE on drain:** send `event: reconnect` before closing; clients reconnect at once (no backoff, no error UI) with `Last-Event-ID`.

## Final step (after WS15 + WS13b merge): developer docs (user request)

1. Merge `origin/main` into `feat/web-app`, which brings in `docs/DEVELOPMENT.md` and the current root `AGENTS.md`.
2. `docs/DEVELOPMENT.md`: add a "Web app (hosted mode)" section covering:
   - Node 26 on the PATH; no Docker needed
   - `hosted:db` start, stop and reset
   - migrations: `hosted:migrate`, numbered SQL, append-only
   - `.env.hosted.local` setup, including generating the auth secret and the master key
   - `hosted:smoke`, unit tests and e2e
   - testing in a browser, ports, and how to stop everything
3. Root `AGENTS.md`: a short pointer to hosted mode and its scripts.
4. `apps/desktop/AGENTS.md`: the hosted rules —
   - hosted code lives in `src/server/hosted/`
   - fail closed without a user
   - per-user state goes through the tenant registries
   - every route uses `withUser` and is classified in `e2e/isolation/route-cases.ts`
   - migrations are append-only, with RLS and `ON DELETE CASCADE`
   - desktop behaviour is unchanged with hosted mode off
   - no real model calls in tests
5. Add `npm run hosted:dev-idp` (a standalone mock OIDC provider) so testing in a browser needs no Google setup, and document it.
6. Open the pull request (user request): after the docs step and green checks, push `feat/web-app` to `origin` and open a PR into `main` (`Jsn667/orbitutor-monorepo`). Do not merge it or deploy. The PR body summarizes:
   - the workstreams
   - check and e2e results with performance numbers
   - the user decisions
   - open questions and infra prerequisites (`docs/web-app/DEPLOY.md`)
   - what still needs staging (Chromium sandbox on Fly, fly-replay limits, real Google sign-in)
