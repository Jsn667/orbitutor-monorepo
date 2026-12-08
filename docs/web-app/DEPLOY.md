# Deploying OrbiTutor on the web

The web app is `apps/web` (`@orbitutor/web`), served at `https://app.orbitutor.com` from Fly.io machines, with Fly Managed Postgres and Cloudflare R2. The design is in `PLAN.md`; the workspace layout in `RESTRUCTURE.md`.

Files:

- `apps/web/Dockerfile` (and `Dockerfile.dockerignore`): the image, built from the monorepo root. It builds only `apps/web` and the packages it uses.
- `apps/web/fly.toml`: the Fly app.
- `apps/web/fly.staging.toml`: the staging Fly app (`orbitutor-staging`, region `iad`), deployed by hand. It mirrors `fly.toml`; change both together.
- `.github/workflows/hosted.yml`: build, migrate, test, then deploy after a manual approval.
- `.github/workflows/ci.yml`, job `web-image`: builds the image on pull requests that touch `apps/web`, `packages/*` or the root workspace files; job `web` runs the web app's checks and the e2e harness self-tests.

## Environments

Each environment has its own Fly app, Postgres cluster, R2 bucket, OAuth client and secrets; nothing is shared. No secret value is written here.

Staging was torn down on 2026-12-08 to stop paying for it: the Fly app (with its machines, private IP, secrets and deploy token) and its Postgres cluster are destroyed, and `hosted.yml`'s "Deploy to staging" job is off (`if: false`). The R2 bucket `orbitutor-staging` and the GitHub environment `staging` (whose `FLY_API_TOKEN` no longer works) remain. To bring staging back, redo the checklist below for staging with fresh secrets and a new KEK, then re-enable the job.

| Item                   | Staging                                                                           | Production                  |
| ---------------------- | --------------------------------------------------------------------------------- | --------------------------- |
| Fly config             | `apps/web/fly.staging.toml`                                                       | `apps/web/fly.toml`         |
| Fly app (personal org) | `orbitutor-staging` (destroyed 2026-12-08)                                        | not created                 |
| Region                 | `iad`                                                                             | not chosen                  |
| App machines           | `shared-cpu-2x`, 2 GB (a starting size to measure)                                | not chosen                  |
| Postgres cluster       | `orbitutor-staging-db` (`3x9jv028m3e06qp7`), plan `dev-256`, destroyed 2026-12-08 | not created                 |
| R2 bucket              | `orbitutor-staging`                                                               | not created                 |
| Origin                 | not decided (see "Staging access" below)                                          | `https://app.orbitutor.com` |
| KEK backup             | password manager (the owner's)                                                    | —                           |

## Open decisions

These are placeholders until someone decides them. Fly refuses to deploy while `app` and `primary_region` are placeholders.

| Item                                       | Where                                   | Status                                                            |
| ------------------------------------------ | --------------------------------------- | ----------------------------------------------------------------- |
| Production Fly app name                    | `fly.toml` `app`                        | placeholder `replace-me-orbitutor-app`                            |
| Production region (app and Postgres)       | `fly.toml` `primary_region`             | placeholder `replace-me-region`                                   |
| Production machine size and memory         | `fly.toml` `[[vm]]`                     | commented out; measure on staging first                           |
| Request concurrency limits                 | `fly.toml` `[http_service.concurrency]` | `type = "requests"`; limits unset (Fly defaults soft 20, hard 25) |
| Production Postgres plan, backup retention | Fly dashboard                           | not chosen                                                        |
| Production R2 bucket name                  | `R2_BUCKET` secret                      | not chosen                                                        |
| Staging access (who can reach staging)     | Fly IPs, or a proxy in front            | not chosen                                                        |

## One-time setup checklist

Do these once per environment (staging first, then production). Use a staging app with its own Postgres, bucket and OAuth client before production (`PLAN.md`, Verification). Below, `<config>` is `apps/web/fly.staging.toml` or `apps/web/fly.toml` and `<app>` the app named in it.

Prerequisites: a Fly account (`flyctl` from Homebrew, `fly auth login`) and a Cloudflare account with R2 enabled.

### 1. Fly app

- [ ] Create the app with the chosen name: `fly apps create <app> --org personal`. Put the name in `<config>` (`app`) and the region in `primary_region`.
- [ ] Choose the machine size and set `[[vm]]` in `<config>`.
- [ ] After the first deploy, run at least 2 machines in the primary region: `fly scale count 2 --region <region> --config <config>`. The config keeps them always on (`auto_stop_machines = "off"`); when one is lost, the other takes over its users within the lease TTL (~30 s).

### 2. Fly Managed Postgres (same region)

Every request, write-behind flush and lease renewal (every 10 s) goes to the database, so the cluster is in **the same region as `primary_region`** (`fly platform regions` marks where Managed Postgres exists; `fly mpg plans` lists the plans).

The app needs two database users (`PLAN.md`, Postgres schema):

- **Owner**, for migrations: it creates and owns the tables. Its connection string is `DATABASE_MIGRATION_URL`; only the release command uses it.
- **App**, for the server: it must **not** bypass row-level security (no `BYPASSRLS`, not a superuser, not the table owner). Its connection string is `DATABASE_URL`.

- [ ] Create the cluster. It prints its ID; `--json` also gives an admin connection string for `fly mpg proxy` (keep it out of logs):

  ```sh
  fly mpg create --name <app>-db --org personal --region <region> --plan <plan>
  ```

- [ ] Create the two users with Fly's built-in roles. Managed Postgres does not allow `CREATE ROLE`; each user gets one of `schema_admin`, `writer` or `reader`:

  ```sh
  fly mpg users create <cluster id> -u orbitutor_owner -r schema_admin
  fly mpg users create <cluster id> -u orbitutor_app -r writer
  ```

- [ ] Stage both connection strings on the app (`attach` creates the secret and prints the URL with its password):

  ```sh
  fly mpg attach <cluster id> -a <app> -d fly-db -u orbitutor_app
  fly mpg attach <cluster id> -a <app> -d fly-db -u orbitutor_owner --variable-name DATABASE_MIGRATION_URL
  ```

- [ ] Check the roles with `fly mpg proxy <cluster id>` and `psql` as the admin user:

  ```sql
  SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'orbitutor_app'; -- f, f
  ```

  How Fly's roles behave (checked on staging, 2026-12-07):

  - `schema_admin` users log in and switch to the shared `schema_admin` role (`pg_db_role_setting`: `role=schema_admin`), so the migrations' tables are owned by `schema_admin`. `orbitutor_app` is not a member of it, so RLS applies to it.
  - `writer` is a member of `pg_read_all_data` and `pg_write_all_data`: the app user can read and write **every** table and sequence without a grant. No `GRANT` or `ALTER DEFAULT PRIVILEGES` is needed (Fly refuses `ALTER DEFAULT PRIVILEGES FOR ROLE schema_admin` anyway: "MPG system roles cannot be modified").
  - Consequence: the migrations' `REVOKE ALL … FROM` the app role on `user_leases`, `pending_purges` and `audit_log` (0500, 0700) has no effect here. Those tables are still behind RLS (the app user sees only the current user's rows, `app.user_id`), but the app user is no longer limited to their SECURITY DEFINER functions. Locally and in CI (`db/docker/01-roles.sql`) the app role has no such membership.

- [ ] Backups and point-in-time recovery: confirm in the Fly dashboard that backups and PITR are on for the cluster and note the retention. Do one restore to a new cluster before launch (`fly mpg restore`), and write down how long it took.

### 3. Cloudflare R2

- [ ] Create a bucket (one per environment), with a location hint near the Fly region. Create an R2 API token (R2 → Manage API tokens) with **Object Read & Write**, limited to that bucket; Cloudflare shows its secret once. Its values become `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.
- [ ] `R2_ENDPOINT` is the account endpoint **without the bucket**: `https://<account id>.r2.cloudflarestorage.com`. The S3 client uses path-style URLs and adds `/<R2_BUCKET>` itself (`apps/web/server/blobs.ts`); the URL Cloudflare shows with `/<bucket>` at the end would double it.
- [ ] CORS: allow only the app's origin. The browser uploads with presigned `PUT` URLs (WS6), so for production:

  ```json
  [
    {
      "AllowedOrigins": ["https://app.orbitutor.com"],
      "AllowedMethods": ["PUT"],
      "AllowedHeaders": ["content-type"],
      "MaxAgeSeconds": 3600
    }
  ]
  ```

  Add a method or header only when WS6's upload code needs it. The staging bucket allows only the staging origin.

- Lifecycle rule: none needed. Account exports are streamed straight to the browser and never stored (WS11); account deletion purges `u/<userId>/` and `exports/<userId>/`.
- [ ] Leave the bucket private: no public `r2.dev` URL and no custom domain.

### 4. Google OAuth client

- [ ] In Google Cloud Console, create an OAuth client of type "Web application".
- [ ] Authorized redirect URI: `https://app.orbitutor.com/api/auth/callback/google` (staging: the staging origin with the same path).
- [ ] Authorized JavaScript origin: `https://app.orbitutor.com`.
- [ ] Configure the consent screen. While staging is in testing mode, add the test users.
- [ ] The client ID and secret become `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

### 5. Secrets

Set them with `fly secrets set --stage --config <config> NAME=value …` (`--stage` stores them without restarting machines; before the first deploy there are none). Never commit them. To keep a value out of the shell history and process list, pipe `NAME=value` lines into `fly secrets import --stage -a <app>`. `fly secrets list -a <app>` shows names and digests, never values.

Generate the random ones per environment, never reuse staging's in production:

````sh
openssl rand -base64 32   # ORBITUTOR_KEK_V1, and again for BETTER_AUTH_SECRET
``` `fly.toml` `[env]` already sets `AUTH_PROVIDERS=google`, `HOSTNAME` and `PORT`; the image sets `NODE_ENV=production`, `PUPPETEER_EXECUTABLE_PATH`, `ORBITUTOR_SCRATCH_DIR` and `LH_DATA_DIR`.

| Secret                                                                 | Value                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------- |
| `DATABASE_URL`                                                         | app user connection string, from `fly mpg attach` (step 2) |
| `DATABASE_MIGRATION_URL`                                               | owner user connection string, from `fly mpg attach` (step 2) |
| `BETTER_AUTH_SECRET`                                                   | random, at least 32 bytes (`openssl rand -base64 32`)   |
| `BETTER_AUTH_URL`                                                      | `https://app.orbitutor.com` (staging: its own origin)   |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                             | from step 4                                             |
| `ORBITUTOR_KEK_V1`                                                     | key-encryption key, 32 random bytes (format set by WS4) |
| `ORBITUTOR_KEK_ACTIVE`                                                 | the active KEK version, `1` at first                    |
| `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | from step 3                                             |

Never set `ORBITUTOR_E2E` or `MOCK_OIDC_ISSUER` (test only), a model provider key (`AUTH_PROVIDER_ENV_VARS`), or `HTTP_PROXY`/`HTTPS_PROXY`: the hosted server refuses to boot with them (WS4). Keep a copy of each KEK outside Fly: losing it makes every stored user key unreadable.

### 6. DNS and certificate

- [ ] `flyctl certs add app.orbitutor.com --config apps/web/fly.toml`, then create the DNS records it prints in Cloudflare DNS for `orbitutor.com` (a CNAME to `<app>.fly.dev`, or the A/AAAA records). The record must be **DNS only** (grey cloud) so Fly can issue and serve the certificate.
- [ ] `flyctl certs check app.orbitutor.com` until the certificate is issued.

### 7. GitHub

- [ ] Staging: create the environment `staging` (Settings → Environments) with no reviewer, and allow only the `main` branch to deploy. Add the environment secret `FLY_API_TOKEN`: a deploy token for `orbitutor-staging` only (`fly tokens create deploy -a orbitutor-staging`).
- [ ] Production (when its deploy job is added back to `hosted.yml`): create the environment `hosted` with a required reviewer, and allow only the `main` branch to deploy, as for `website`. Add the environment secret `FLY_API_TOKEN`: a deploy token for the production app only (`fly tokens create deploy --config apps/web/fly.toml`).

## Staging without sign-in

Until staging has its Google OAuth client, `apps/web/fly.staging.toml` sets `ORBITUTOR_STAGING_NO_LOGIN = "1"` (`apps/web/server/no-login.ts`). The image is the normal production build; only this runtime variable differs.

- **What it does.** There is no sign-in: every page and API request is one fixed staging user, a real row of the `"user"` table (email `staging@orbitutor.invalid`, name `Staging`) created by the first request. Everything else runs as for a signed-in user: leases and fly-replay across both machines, Postgres with RLS, encrypted keys, R2 uploads, the account routes. `/sign-in` sends the browser to `/chat/new`.
- **Everyone reaching staging shares that one user's data**: chats, graph, settings and saved API keys. Keep staging private.
- **Secrets it does not need.** `AUTH_PROVIDERS` is not read, so `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are not needed (step 4 can wait). Every other secret of step 5 is still required, `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` included.
- **Guards.** The value must be exactly `1`. The server refuses to boot (and refuses every request) with it on unless `BETTER_AUTH_URL` is a loopback origin (`localhost`, `127.0.0.1` or `[::1]`); staging's is `http://localhost:3000`, the `fly proxy` URL, so the same variable on production (`https://app.orbitutor.com`) fails loudly. Requests whose `Host` is not that origin's host (`localhost:3000`) get 403, except `/api/healthz`; this also stops a DNS-rebinding page in the owner's browser from reading staging through the proxy. Never set it in `fly.toml`.
- **Sign out** succeeds and lands back in the app as the same user. **Delete account** works as usual (the user's rows, blobs and keys are purged); the next request creates a new, empty staging user with a new id.
- **Turning sign-in on.** Do step 4, set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and remove the line from `fly.staging.toml` (its `AUTH_PROVIDERS = "google"` then applies). The staging user's row stays; delete it if it is no longer wanted.

## How a deploy runs

1. A push to `main` passes CI. `hosted.yml` checks out that exact commit.
2. Job `image` builds `apps/web/Dockerfile` once and runs `npm run migrate` from the image twice against an empty Postgres 17 service container.
3. Job `e2e` runs `npm run e2e -w @orbitutor/web` (the Playwright suite in `apps/web/e2e`, WS13): one e2e build, then the suites against several standalone servers of it.
4. Job `staging` (no approval) pushes the same image to `registry.fly.io/orbitutor-staging:<commit>` and runs `flyctl deploy --config apps/web/fly.staging.toml --image … --no-public-ips`. Fly runs the migrations (`release_command`) once, then replaces the machines one at a time; each new machine must pass `/api/healthz` before the next is replaced. A machine being replaced gets `SIGTERM` and up to 300 s to drain.

Production has no deploy job yet (owner decision, 2026-12-08): it is added back to `hosted.yml`, after the staging job and behind the `hosted` environment's approval, once production's app, region and secrets exist.

A manual deploy does the same from the repo root:

```sh
docker buildx build --platform linux/amd64 -f apps/web/Dockerfile -t registry.fly.io/<app>:manual .
fly auth docker
docker push registry.fly.io/<app>:manual
fly deploy --config <config> --image registry.fly.io/<app>:manual
```

Without Docker locally, Fly's remote builder builds and deploys in one step (pass the ignore file: flyctl otherwise looks for `.dockerignore` at the root and would send `.env` files and `node_modules`):

```sh
fly deploy . --config <config> --dockerfile apps/web/Dockerfile \
  --ignorefile apps/web/Dockerfile.dockerignore --remote-only
```

## Automating the Cloudflare side

Wrangler (`npx wrangler`, already in the repo's dependencies; `wrangler login` once) covers the bucket:

```sh
npx wrangler r2 bucket create <bucket> --location enam
npx wrangler r2 bucket cors set <bucket> --file cors.json
npx wrangler r2 bucket cors list <bucket>
```

Wrangler's CORS file has its own shape (`{"rules": [{"allowed": {"origins": […], "methods": ["PUT"], "headers": ["content-type"]}, "maxAgeSeconds": 3600}]}`); check `cors list` after setting it. Wrangler cannot create the bucket's **R2 API token** (the S3 access key pair); that is the dashboard, or the Cloudflare API with a token allowed to create tokens.

## Open questions

- The website links to `https://app.orbitutor.com/sign-in`. The website deploy should wait until the hosted app is live there, or the link leads nowhere.
````
