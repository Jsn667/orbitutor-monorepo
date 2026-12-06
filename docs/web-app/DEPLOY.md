# Deploying OrbiTutor on the web

The hosted server is `apps/desktop` in hosted mode (`ORBITUTOR_HOSTED=1`), served at `https://app.orbitutor.com` from Fly.io machines, with Fly Managed Postgres and Cloudflare R2. The design is in `PLAN.md`.

Files:

- `apps/desktop/Dockerfile.hosted` (and `Dockerfile.hosted.dockerignore`): the image, built from the monorepo root.
- `apps/desktop/fly.toml`: the Fly app.
- `.github/workflows/hosted.yml`: build, migrate, test, then deploy after a manual approval.
- `.github/workflows/ci.yml`, job `hosted-image`: builds the image on pull requests.

## Open decisions

These are placeholders until someone decides them. Fly refuses to deploy while `app` and `primary_region` are placeholders.

| Item                                         | Where                                   | Status                                                            |
| -------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------- |
| Fly app name (production, and a staging app) | `fly.toml` `app`                        | placeholder `replace-me-orbitutor-app`                            |
| Region (the same for the app and Postgres)   | `fly.toml` `primary_region`             | placeholder `replace-me-region`                                   |
| Machine size and memory                      | `fly.toml` `[[vm]]`                     | commented out; Fly's default applies until set                    |
| Request concurrency limits                   | `fly.toml` `[http_service.concurrency]` | `type = "requests"`; limits unset (Fly defaults soft 20, hard 25) |
| Postgres plan, size and backup retention     | Fly dashboard                           | not chosen                                                        |
| R2 bucket name                               | `R2_BUCKET` secret                      | not chosen                                                        |

## One-time setup checklist

Do these once per environment (staging first, then production). Use a staging app with its own Postgres, bucket and OAuth client before production (`PLAN.md`, Verification).

### 1. Fly app

- [ ] Create the app with the chosen name: `flyctl apps create <app>`. Put the name in `fly.toml` (`app`) and the region in `primary_region`.
- [ ] Choose the machine size and uncomment `[[vm]]` in `fly.toml`.
- [ ] After the first deploy, run at least 2 machines in the primary region: `flyctl scale count 2 --region <region> --config apps/desktop/fly.toml`. `fly.toml` keeps them always on (`auto_stop_machines = "off"`); when one is lost, the other takes over its users within the lease TTL (~30 s).

### 2. Fly Managed Postgres (same region)

- [ ] Create a Fly Managed Postgres cluster in **the same region as `primary_region`**. Every request, write-behind flush and lease renewal (every 10 s) goes to the database.
- [ ] Create two roles (`PLAN.md`, Postgres schema):
  - **Owner role**, for migrations. It owns the schema and tables. Its connection string is `DATABASE_MIGRATION_URL`; only the release command uses it.
  - **App role**, for the server. It must **not** have `BYPASSRLS` (and must not be a superuser or the table owner, which also skip row-level security unless the table forces it). Its connection string is `DATABASE_URL`.

  For example, as an administrator (names and passwords are yours to choose):

  ```sql
  CREATE ROLE orbitutor_owner LOGIN PASSWORD '…';
  CREATE ROLE orbitutor_app LOGIN PASSWORD '…' NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
  -- The privileges the app role gets on the tables are granted by the migrations (WS0).
  ```

  Check afterwards: `SELECT rolname, rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'orbitutor_app';` must show `f`, `f`.

- [ ] Backups and point-in-time recovery: confirm in the Fly dashboard that backups and PITR are on for the cluster and note the retention. Do one restore to a new cluster before launch, and write down how long it took.

### 3. Cloudflare R2

- [ ] Create a bucket (one per environment). Create an R2 API token limited to that bucket with object read and write. Its values become `R2_ENDPOINT` (`https://<account id>.r2.cloudflarestorage.com`), `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.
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

- [ ] Lifecycle: delete export archives 7 days after they are written (WS11). **Blocked:** R2 lifecycle rules match a key prefix from the bucket root, and the planned export key `u/<userId>/exports/<id>.zip` has no common root prefix. See "Open questions" below; once the key layout is decided, add the rule (Cloudflare dashboard → bucket → Settings → Object lifecycle rules → delete objects 7 days after upload, for that prefix).
- [ ] Leave the bucket private: no public `r2.dev` URL and no custom domain.

### 4. Google OAuth client

- [ ] In Google Cloud Console, create an OAuth client of type "Web application".
- [ ] Authorized redirect URI: `https://app.orbitutor.com/api/auth/callback/google` (staging: the staging origin with the same path).
- [ ] Authorized JavaScript origin: `https://app.orbitutor.com`.
- [ ] Configure the consent screen. While staging is in testing mode, add the test users.
- [ ] The client ID and secret become `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

### 5. Secrets

Set them with `flyctl secrets set --config apps/desktop/fly.toml NAME=value …` (or `--stage` before the first deploy). Never commit them. `fly.toml` `[env]` already sets `ORBITUTOR_HOSTED=1`, `AUTH_PROVIDERS=google`, `HOSTNAME` and `PORT`; the image sets `NODE_ENV=production`, `PUPPETEER_EXECUTABLE_PATH`, `ORBITUTOR_SCRATCH_DIR` and `LH_DATA_DIR`.

| Secret                                                                 | Value                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------- |
| `DATABASE_URL`                                                         | app role connection string (no `BYPASSRLS`)             |
| `DATABASE_MIGRATION_URL`                                               | owner role connection string (migrations only)          |
| `BETTER_AUTH_SECRET`                                                   | random, at least 32 bytes (`openssl rand -base64 32`)   |
| `BETTER_AUTH_URL`                                                      | `https://app.orbitutor.com` (staging: its own origin)   |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                             | from step 4                                             |
| `ORBITUTOR_KEK_V1`                                                     | key-encryption key, 32 random bytes (format set by WS4) |
| `ORBITUTOR_KEK_ACTIVE`                                                 | the active KEK version, `1` at first                    |
| `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | from step 3                                             |

Never set `ORBITUTOR_E2E` or `MOCK_OIDC_ISSUER` (test only), a model provider key (`AUTH_PROVIDER_ENV_VARS`), or `HTTP_PROXY`/`HTTPS_PROXY`: the hosted server refuses to boot with them (WS4). Keep a copy of each KEK outside Fly: losing it makes every stored user key unreadable.

### 6. DNS and certificate

- [ ] `flyctl certs add app.orbitutor.com --config apps/desktop/fly.toml`, then create the DNS records it prints in Cloudflare DNS for `orbitutor.com` (a CNAME to `<app>.fly.dev`, or the A/AAAA records). The record must be **DNS only** (grey cloud) so Fly can issue and serve the certificate.
- [ ] `flyctl certs check app.orbitutor.com` until the certificate is issued.

### 7. GitHub

- [ ] Create the environment `hosted` (Settings → Environments) with a required reviewer, and allow only the `main` branch to deploy, as for `website`.
- [ ] Add the environment secret `FLY_API_TOKEN`: a deploy token for this app only (`flyctl tokens create deploy --config apps/desktop/fly.toml`).

## How a deploy runs

1. A push to `main` passes CI. `hosted.yml` checks out that exact commit.
2. Job `image` builds `Dockerfile.hosted` once and runs `npm run hosted:migrate` from the image twice against an empty Postgres 17 service container.
3. Job `e2e` runs `npm run e2e -w orbitutor` (the Playwright suite in `apps/desktop/e2e`, WS13).
4. Job `deploy` waits for approval, pushes the same image to `registry.fly.io/<app>:<commit>` and runs `flyctl deploy --image`. Fly runs the migrations (`release_command`) once, then replaces the machines one at a time; each new machine must pass `/api/healthz` before the next is replaced. A machine being replaced gets `SIGTERM` and up to 300 s to drain.

A manual deploy (for example the first one to staging) does the same from the repo root:

```sh
docker buildx build --platform linux/amd64 -f apps/desktop/Dockerfile.hosted -t registry.fly.io/<app>:manual .
flyctl auth docker
docker push registry.fly.io/<app>:manual
flyctl deploy --config apps/desktop/fly.toml --image registry.fly.io/<app>:manual
```

## Open questions

- The export lifecycle rule (step 3) needs export archives under a common bucket-root prefix (for example `exports/<userId>/<id>.zip`) or in a separate bucket. That changes the R2 layout in `PLAN.md` (WS6, WS11).
- The website links to `https://app.orbitutor.com/sign-in`. The website deploy should wait until the hosted app is live there, or the link leads nowhere.
