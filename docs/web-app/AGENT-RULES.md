# Rules for every web-app workstream agent

Read these before starting a workstream brief (`ws-NN.md`). The full design is in `PLAN.md`.

## Environment

- Use Node 26 from Homebrew: run commands with `PATH=/opt/homebrew/bin:$PATH`. The nvm default (Node 24) is too old for this repo. Nix and Docker are not installed on this machine.
- Install from the repo root with `npm ci`; add a dependency only with `npm install <pkg> -w <package>`.
- Postgres: Homebrew Postgres 18 is installed but not running. Never start a system service. Use the throwaway cluster from WS0 (`npm run hosted:db -w orbitutor`, data under `apps/desktop/.hosted-dev/`, port 54329). Until WS0 lands, unit tests use `@electric-sql/pglite` (in-process Postgres).
- OIDC for tests: a Node mock provider (`oauth2-mock-server`), never real Google.
- Object storage: `blobs.ts` talks S3 to R2 in production and MinIO in CI. Locally, when no S3 endpoint is configured, use its filesystem driver (allowed only when `NODE_ENV !== "production"`).
- CI (GitHub Actions) may use Docker service containers (Postgres, MinIO); the `docker-compose.*.yml` files are for CI and for developers who have Docker.

## Working rules

- Read the root `AGENTS.md` and `apps/desktop/AGENTS.md`. Next.js 16 differs from your training data: read the relevant guide in `node_modules/next/dist/docs/` before writing Next code.
- **No guessing.** If a design or behaviour decision is not settled by `PLAN.md` or your brief, stop and put the question in your final report. Do not invent defaults, names, UX or prompt wording.
- Only edit the files your brief says you own. If you need a change in another stream's file, describe it in your report instead.
- Desktop behaviour must not change when `ORBITUTOR_HOSTED` is unset. Keep hosted logic under `apps/desktop/src/server/hosted/` with thin hooks into existing files.
- Hosted mode fails closed: with no user context, store and key access must throw, never fall back to shared state.
- Never touch real data folders (`~/Library/Application Support/LearnHarness|OrbiTutor`). Tests use a temp `LH_DATA_DIR`.
- Never make real model calls; use the fake providers in `apps/desktop/tests/helpers/`.
- A change to `packages/core` must stay pure and pass `npx turbo run typecheck lint test --filter=@orbitutor/core --filter=orbitutor --filter=orbitutor-mobile`.
- Before finishing, run `npx turbo run typecheck lint test --filter=orbitutor` (plus any other affected package) and report the real result.
- Commit on your branch with Conventional Commits (`feat(desktop): …`, `refactor(core): …`, `test(desktop): …`), ending each message with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
- Never push, open PRs or deploy.

## Final report (keep it short)

1. What you built, and the commits.
2. Check results (the commands and pass/fail).
3. Contract changes other streams need to know about.
4. Open questions for the user (no-guessing items).
5. Anything left undone.
