# OrbiTutor on the web: tasks only the owner can do

Everything else (code, tests, docs, the PR) is handled by the agents. These items need your accounts, money, approval or product judgement. Step-by-step commands for the infra items are in `DEPLOY.md`; the decisions so far are in `PLAN.md` (Decisions logs).

## 1. Decisions to make

Each item has a provisional default in the code; nothing blocks on them, but please confirm or change.

- [ ] **Recommended models per provider** (one-click onboarding). Provisional table in `packages/core/src/recommended-models.ts`:

  | Provider   | Strong                      | Cheap                      | Vision                      |
  | ---------- | --------------------------- | -------------------------- | --------------------------- |
  | Anthropic  | claude-opus-5-5             | claude-haiku-5-5           | claude-sonnet-5-5           |
  | OpenAI     | gpt-6.1-sol                 | gpt-6-luna                 | gpt-6.1-sol                 |
  | Google     | gemini-pro-latest           | gemini-flash-lite-latest   | gemini-flash-latest         |
  | OpenRouter | anthropic/claude-sonnet-5.5 | anthropic/claude-haiku-5.5 | anthropic/claude-sonnet-5.5 |
  | xAI        | grok-4.7                    | grok-4.3                   | grok-4.7                    |
  | Mistral    | mistral-large-4             | mistral-small-latest       | mistral-medium-latest       |
  | DeepSeek   | deepseek-v4-pro             | deepseek-flash             | deepseek-flash              |

- [ ] **Key check at onboarding**: today it only confirms the key was saved. Should a new endpoint make one cheap call to the provider to prove the key works?
- [ ] **Demo-check sandbox**: Chromium runs as the same unprivileged user as the server. If something escapes Chromium's own sandbox, it could read the server's environment, which includes its secrets. Accept that for v1, or add a privileged launcher that runs Chromium as a separate user?
- [ ] **CDN imports in generated demos**: web checks block all network access, so demos that load libraries from a CDN fail and get rewritten. Change the demo prompt for the web, or allow-list known CDNs (which weakens the block)?
- [ ] **Limits** (provisional):
  - [ ] 2 demo checks per machine, 1 per user, 60 s timeout
  - [ ] a memory cap per Chromium?
  - [ ] 100 loaded users per machine
  - [ ] 20 sign-in attempts per 10 s per IP
  - [ ] 7-day sessions
  - [ ] uploads up to 25 MB, PDF, images and text notes only
- [ ] **Small behaviour choices** (current default in parentheses):
  - [ ] Dictation without a Deepgram key returns 409 (rest of the app uses 503).
  - [ ] Rate-limited sign-in shows a raw error (vs. a friendly page).
  - [ ] Failed save after a reply shows an error in the chat but isn't recorded in the chat's error history.
  - [ ] Deleting your account requires typing your email (case-insensitive).
  - [ ] Exports keep image references instead of embedding images, so they aren't importable into the desktop app as-is.
- [ ] **Audit log retention**: how long to keep account-deletion audit entries, and whether exports should be audited too.
- [ ] **Plain-key providers only on the web**: no Bedrock, Vertex, Azure or other providers that use machine credentials. OK?
- [ ] **Hidden settings**: out-of-scope settings are hidden, not greyed out; ChatGPT shows "Coming soon". OK?

## 2. Accounts and infrastructure (staging first, then production)

- [ ] **Names and sizing**:
  - [ ] Fly app names (production and staging)
  - [ ] one region shared by the app and Postgres
  - [ ] machine size and concurrency limits
  - [ ] Postgres plan and backup/PITR retention
  - [ ] R2 bucket name per environment
- [ ] **Fly**: create the apps; put the name and region in `apps/desktop/fly.toml`; after the first deploy, scale to 2 machines.
- [ ] **Fly Managed Postgres** (same region):
  - [ ] create the owner role (migrations) and the app role (no `BYPASSRLS`) per `DEPLOY.md`
  - [ ] confirm backups/PITR
  - [ ] do one restore drill before launch
- [ ] **Cloudflare R2**:
  - [ ] create the bucket and a token limited to it
  - [ ] CORS allowing only `https://app.orbitutor.com`
  - [ ] keep the bucket private
  - (No lifecycle rule is needed: exports are streamed, never stored.)
- [ ] **Google OAuth**:
  - [ ] create a "Web application" client with redirect `https://app.orbitutor.com/api/auth/callback/google` (plus the staging origin)
  - [ ] configure the consent screen and add test users for staging
  - [ ] **before public launch**, submit the consent screen for Google verification (can take days to weeks)
- [ ] **Secrets in Fly** (`flyctl secrets set`):
  - [ ] `DATABASE_URL`, `DATABASE_MIGRATION_URL`
  - [ ] `BETTER_AUTH_SECRET` (`openssl rand -base64 32`), `BETTER_AUTH_URL`
  - [ ] `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
  - [ ] `ORBITUTOR_KEK_V1` (`openssl rand -base64 32`), `ORBITUTOR_KEK_ACTIVE=1`
  - [ ] `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
  - [ ] **Keep an offline backup of `ORBITUTOR_KEK_V1`.** If it is lost, every user's saved API keys become unreadable.
- [ ] **DNS**:
  - [ ] `flyctl certs add app.orbitutor.com`
  - [ ] add the printed record in Cloudflare as **DNS only** (grey cloud)
  - [ ] wait for `flyctl certs check` to pass
- [ ] **GitHub**:
  - [ ] create the `hosted` environment with you as required reviewer, `main` only
  - [ ] add `FLY_API_TOKEN` (`flyctl tokens create deploy`)
- [ ] **OpenAI**: submit the Sign in with ChatGPT interest form for hosted plan usage (https://openai.com/form/sign-in-with-chatgpt-interest/). The web app shows "Coming soon" until approved.

## 3. Staging checks that need real infrastructure

Agents can run these once staging exists; you need to provide access, or run them yourself.

- [ ] **Chromium sandbox on Fly**: on a staging machine, run `su node -s /bin/sh -c 'unshare --user true'`. If it fails, decide: install Debian's `chromium-sandbox` helper, or turn demo checks off on the web.
- [ ] **Fly request forwarding**: measure the real `fly-replay` body limit (1 MB documented vs ~10 MB reported), the error when the target machine is stopped, and live-stream delay through a replay.
- [ ] **Real Google sign-in** end to end on the staging domain.
- [ ] **Failover drill**: stop one machine mid-chat; the other takes over within ~30 s with no lost history.
- [ ] Run the e2e suites against staging and review the measured speed against the targets.

## 4. Launch

- [ ] **Review and merge the PR** from `feat/web-app` into `main`. Agents open it but never merge.
- [ ] **Approve the `hosted` deploy** in GitHub Actions (manual approval gate).
- [ ] **Deploy the website only after app.orbitutor.com is live**, so the new "Sign in / Use on the web" links don't lead nowhere.
- [ ] Decide on launch messaging: the hero still says "Open source · Mac and iPhone".

## 5. After launch (optional, later)

- [ ] **ChatGPT subscription**: after OpenAI approves, ask for WS8 to be built.
- [ ] **Apple / Facebook sign-in**: create each provider's OAuth app and secrets. The code side is a config entry.
- [ ] **Monitoring and alerts**: choose a tool and set an on-call contact.
- [ ] **Users per machine**: retune the cap from measured memory per user.
