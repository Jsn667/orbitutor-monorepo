<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# No guessing

All design authority belongs to the human. **Never guess a design or implementation decision.** If anything is ambiguous — naming, behavior, data shapes, UX, defaults, scope boundaries, prompt wording — STOP and ask with the ask-user-question tool before proceeding. If you are "a little unsure," you are unsure: ask. A wrong guess is far more expensive than a question. Ask early, ask specific, one question per call.

Concretely: first investigate and plan rigorously (asking the user design questions along the way), get the plan approved by the user, and only then implement. Implementation should be mechanical execution of an approved plan — not interpretation.

# Hosted mode (the web app)

With `ORBITUTOR_HOSTED=1` this server is the multi-user web app (`docs/web-app/PLAN.md`; local run in `docs/DEVELOPMENT.md` section 6). These rules apply to any change that can run in hosted mode:

- **Desktop stays the same.** With `ORBITUTOR_HOSTED` unset, behaviour must be byte-identical. Put hosted logic in `src/server/hosted/` (contracts in its `README.md`). The shared packages never read the mode: hosted behaviour reaches them only through their hooks (`packages/server/HOOKS.md`, installed by `src/server/hosted/hooks.ts`) and the UI's facts and slots.
- **Fail closed.** In hosted mode, store, key and registry access without a user context throws; never fall back to shared or machine-wide state. Background work started for a user must keep running inside that user's context (`runAsUser`).
- **Per-user state.** Store data only through the stores (`activeStores()` / `stores`), never `fs` in a data folder. In-process registries and emitters go through `registryState`/`registryLocal` (`@orbitutor/server/agent/registry-scope.ts`, scoped per user by `src/server/hosted/tenant.ts`); server events are scoped by user.
- **Routes.** Wrap every `app/api/**` handler with `withUser`. A route that takes an id (path, body or query) answers 404 for another user's id, without revealing that it exists. Classify every new route in `e2e/isolation/route-cases.ts`; a harness test fails otherwise.
- **Capabilities.** Features that need the local machine (CLIs, local files, Electron) are off in hosted mode through `src/server/hosted/capabilities.ts`, plus a guard at their entry function (`assertCapability`/`capabilityOn` from `@orbitutor/server/capabilities.ts`).
- **Keys.** Never read provider keys from `process.env` in hosted mode; they are per user, encrypted, and resolved through the user's context. Outbound requests to user-supplied URLs go through the SSRF-safe fetch.
- **Migrations.** Add a new `db/migrations/NNNN_name.sql`; never edit an applied one. Every user table has `user_id … REFERENCES "user"(id) ON DELETE CASCADE`, row-level security with the policy `<table>_own_rows` on `current_setting('app.user_id', true)`, and must be added to the account export or its exclusion list (a test checks).
- **Tests.** Never make real model calls; use the fake providers in `tests/helpers/`. Real-Postgres tests use `tests/helpers/hosted-pg.ts`; signed-in route tests use `tests/helpers/hosted-session.ts`; a test that runs package code with `ORBITUTOR_HOSTED=1` imports `tests/helpers/hosted-hooks.ts` before any package module (after setting `LH_DATA_DIR` and friends). Run `npm run hosted:smoke -w orbitutor` after changing boot, auth, leases or storage, and `npm run e2e -w orbitutor` for security-relevant changes.
