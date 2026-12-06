# The OrbiTutor website

The orbitutor.com website, in `apps/website` of the OrbiTutor monorepo. It started as a static page (issue 22, phase B2) and is now a Next.js app on Cloudflare Workers, built with [OpenNext](https://opennext.js.org/cloudflare), so it can gain server features. The pages are React Server Components: they ship only Next's own scripts, with no client components, cookies, analytics or external requests.

## Files

- `app/layout.tsx`: the `<html>` shell and the page metadata (title, description, icons, Open Graph, theme colors). It renders each request on the server, so that each response gets a new CSP nonce.
- `app/page.tsx`: the home page.
- `app/not-found.tsx`: the "Page not found" page (status 404, `noindex`).
- `app/globals.css`: the styles. The colors are the Grove palette (issue 22, phase C). Light and dark mode follow the system setting.
- `proxy.ts` and `csp.ts`: the response headers of each page. The proxy makes a new nonce for each request and sends a Content Security Policy that allows only scripts from this site with that nonce (`script-src 'self' 'nonce-…' 'strict-dynamic'`). Next puts the nonce on its own scripts. The rest of the policy is the static site's: `default-src 'none'`, styles, images and media from this site only, and `frame-ancestors 'none'`.
- `public/`: the static files that Cloudflare serves directly: `assets/orbitutor-logo.svg` (the logo in the header, the hero and the footer), `assets/download.svg`, `favicon.svg`, `favicon.ico` and `_headers`.
  - `favicon.svg`: the tab icon. It is the logo glyph only, with no tile, and it fills about 94% of the square. The glyph is Grove primary green: `#0b7a4b` in light mode and `#2fd08a` in dark mode (a `prefers-color-scheme` rule inside the SVG). A test checks these colors against `app/globals.css`.
  - `favicon.ico`: the tab icon at 16, 32 and 48 px, for browsers that ask for `/favicon.ico` by name. It has one color, `#138c58`, which has at least 3:1 contrast on light and dark tab bars. Make it again from `favicon.svg` when the icon changes.
  - `_headers`: the response headers of the static files (the strict Content Security Policy with no scripts, the referrer policy and others). Cloudflare reads this file and does not serve it. Do not add comment lines to it.
- `wrangler.jsonc` and `open-next.config.ts`: the Cloudflare Workers config. OpenNext builds the app into `.open-next/` (not in git): `worker.js` and the static files.
- `scripts/check-download-links.mjs`: a manual check that each desktop download exists on GitHub (see "Desktop downloads").
- `tests/site.test.ts`: starts the production build with `next start` and checks the desktop download links, the local links and files, the nonce scripts and the CSP, the files allowed in `public/`, the absence of external loads, the demo clip attributes, the AGPL notice, the LearnHarness credit, the link to the author's page, the headers and WCAG AA contrast.

## Develop and preview

From the monorepo root (after `npm ci`):

```bash
npm run dev -w apps/website       # next dev on http://localhost:3000
npm test -w apps/website          # next build, then the tests against next start
npm run preview -w apps/website   # the OpenNext build in workerd, as on Cloudflare
```

In `next dev`, the policy also allows `'unsafe-eval'`, inline styles and the dev WebSocket, which React and Next need in development only.

OpenNext marks Node.js middleware (Next 16's `proxy.ts`) as experimental on Cloudflare. The preview in workerd sends the nonce and the headers correctly (checked 2026-12-05 with `@opennextjs/cloudflare` 1.20.20). Check the preview again after each OpenNext or Next upgrade.

## Host: Cloudflare Workers (static assets) on orbitutor.com

The user chose Cloudflare (2026-11-24). Cloudflare tells new projects to use Workers, not Pages, so the site uses an assets-only Worker. Requests for static files are free. The limits are 25 MiB for each file and 20,000 files.

The user registered `orbitutor.com` at Cloudflare Registrar (2026-11-29). The zone uses the Cloudflare nameservers. `wrangler.jsonc` attaches the domain to the Worker (`"routes": [{ "pattern": "orbitutor.com", "custom_domain": true }]`). On deploy, Cloudflare makes the DNS record and the certificate. `npm run deploy:dry-run -w apps/website` builds the app and checks the config.

### Deploy with GitHub Actions

`.github/workflows/website.yml` deploys the site. User decision (2026-11-29): use GitHub Actions, not Workers Builds, because the deploy must wait for the tests.

- A pull request that changes `apps/website/` builds the site and runs a Wrangler dry run. It needs no secrets.
- On `main`, the deploy starts only after the CI workflow passes for the same commit. It deploys that exact commit.
- **Actions > Website > Run workflow** on `main` deploys the current `main` again (for example after a change to the secrets).
- The workflow uses `cloudflare/wrangler-action@v4` and the Wrangler version in its `WRANGLER_VERSION` variable.
- The deploy job uses the GitHub environment `website`. User decision (2026-11-29): a merge must not change the live site by itself. The environment has a required reviewer (the repo owner) and allows only `main`. So each deploy waits for an approval.

### Approve a deploy

1. Merge the PR. CI runs on `main`.
2. When CI passes, the Website workflow starts and the job "Deploy to orbitutor.com" shows "Waiting". GitHub also sends you a notification.
3. Open **Actions > Website**, select the run, then **Review deployments**.
4. Select the `website` environment, then **Approve and deploy**. To skip this commit, select **Reject**.

Approve only after you have looked at the change. A PR's dry run shows that the config is valid; it does not show the page. Preview the page locally first (see "Preview").

To change the reviewers or the branch rule, open the repo **Settings > Environments > website**.

One-time setup (the user does these steps):

1. If you made the Worker in the dashboard first, keep it. Do not delete it.
   - In its **Settings > Build**, disconnect the Git repository. Otherwise each push deploys twice (a first dashboard build on 2026-11-29 failed).
   - The workflow deploys to the Worker named `orbitutor-website` (the `name` in `wrangler.jsonc`). If your Worker has another name, the workflow makes a new one, and you can then delete the old one.
2. In Cloudflare, open **My Profile > API Tokens** and create a custom token with the permission policy "Edit Cloudflare Workers". Limit it to your account and the `orbitutor.com` zone.
3. Copy the account ID from the Cloudflare dashboard.
4. In GitHub, open the repo **Settings > Environments > website**. Add the environment secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Do not add them as repository secrets: environment secrets go only to an approved deploy job on `main`, and other workflows cannot read them (user decision, 2026-11-29).
5. Open **Actions > Website > Run workflow** on `main`. When it is done, open `https://orbitutor.com/`.

If the deploy fails with an authentication or permission error, the token probably needs more rights for the custom domain. Read the error in the job log and add only the permission it names.

### Redirect www to the root domain

A Worker on `orbitutor.com` does not get requests for `www.orbitutor.com`. Add a redirect:

1. In the `orbitutor.com` zone, open **DNS** and add a proxied `A` record: name `www`, address `192.0.2.0`. The address is a placeholder; Cloudflare answers before the request goes there.
2. Open **Rules** and create a Redirect Rule from the template "Redirect from WWW to root". Use status 301 and keep the query string.

### Check after each deploy

- `https://orbitutor.com/` shows the page with a valid certificate.
- `https://www.orbitutor.com/` redirects to `https://orbitutor.com/`.
- `https://orbitutor.com/no-such-page` shows the 404 page with status 404.
- The page response has the headers from `proxy.ts`, and a static file such as `/favicon.svg` has the headers from `public/_headers` (`curl -sI https://orbitutor.com/`).

Check the dashboard field names when you do this. They come from the Cloudflare docs of 2026-11-29.

## Demos (screenshots and short clips)

Each project page shows the real app, like the LearnHarness site. Use the same rules for each project.

- Put the files in `public/media/`.
- Use only test data, for example the golden test data. Never record the user's real courses.
- Screenshots: WebP or PNG, with alt text that says what the screen shows.
- Clips: MP4 (H.264), 5–15 seconds, no sound, about 2–5 MB each. The limit is 25 MiB for each file. Put longer videos on YouTube as a link, or on Cloudflare R2.
- Record the iPhone app in the Simulator with `xcrun simctl io booted recordVideo demo.mov`. Record the Mac app with the macOS screen recorder (Shift-Command-5). Convert and shrink the result to MP4.
- Show a clip with this markup. In JSX, write `autoPlay`, `muted`, `loop`, `playsInline` and `preload`. It needs no script, and it respects the page's Content Security Policy (`media-src 'self'`):

  ```html
  <figure class="demo">
    <video
      src="/media/teach.mp4"
      poster="/media/teach.webp"
      autoplay
      muted
      loop
      playsinline
      preload="none"
      width="1280"
      height="800"
    ></video>
    <figcaption>A lesson step on the iPhone.</figcaption>
  </figure>
  ```

- The poster image shows before the clip loads, and for visitors who turn off autoplay. The test fails if a clip has no `muted`, `playsinline` or `poster`.

## Desktop downloads

The Download section (`#download` in `app/page.tsx`) is like learnharness.ai/download. It shows the release version, a link to the release notes, a link to all releases, and one card for each desktop installer:

| Card                  | `data-download`  | File in the release             |
| --------------------- | ---------------- | ------------------------------- |
| macOS · Apple Silicon | `mac-arm64`      | `OrbiTutor-<v>-arm64.dmg`       |
| macOS · Intel         | `mac-x64`        | `OrbiTutor-<v>-x64.dmg`         |
| Windows               | `windows-x64`    | `OrbiTutor-<v>-x64-setup.exe`   |
| Linux · AppImage      | `linux-appimage` | `OrbiTutor-<v>-x86_64.AppImage` |
| Linux · Debian/Ubuntu | `linux-deb`      | `OrbiTutor-<v>-amd64.deb`       |

On a phone (560 px or less), only the Apple Silicon card shows. The other four are in a closed "More versions" panel (a `<details>` element, no script). On wider screens the panel has no box (`display: contents`), its four cards join the same grid, and it is always open. A browser without `::details-content` support shows the panel with its summary on all screens, so every download stays reachable.

Each link is a fixed GitHub URL: `https://github.com/Jsn667/orbitutor-monorepo/releases/download/v<v>/<file>`. The page does not ask GitHub for the latest release. The desktop files are built and uploaded by hand: see `apps/desktop/docs/fork-releases.md`.

For each new desktop release:

1. Wait until the release is published on GitHub. The files of a draft release give 404.
2. In `app/page.tsx`, change the version in the badge, in the release notes link and in the five download links.
3. Run `npm test -w apps/website`. The test fails if a link has a different version or a wrong file name.
4. Run `node apps/website/scripts/check-download-links.mjs`. It fails if a file does not exist on GitHub.
5. Open a PR, merge it, and approve the deploy (see "Approve a deploy").

The install notes under the cards say how to find the Mac chip, that the Mac apps are signed and notarized, that the Windows installer is not signed (SmartScreen), and how to make the AppImage executable. Change them when the signing changes.

## Rules for changes

- Do not add a store link before the App Store listing exists. When it exists, change the test that blocks store links in the same commit.
- A desktop download link must point to a published desktop release of `Jsn667/orbitutor-monorepo` (see "Desktop downloads"). A test refuses any other file download.
- Keep the LearnHarness credit in the About section and the footer, and keep the AGPL notice and the source links.
- Keep the footer link to the author's page (`https://www.christiangonzalezlopez.com`). It lists the other projects.
- Do not add client scripts beyond Next's own, analytics, web fonts or other external resources. A client component needs a decision first: it changes the page's no-tracking promise in the footer.
- Put only web files in `public/` (HTML, CSS, images, video, `favicon.ico`, `_headers`). Cloudflare serves every file in that folder. A test fails on any other file and on any dotfile, such as `.env`.
- Run `npm test -w apps/website` after each change.
