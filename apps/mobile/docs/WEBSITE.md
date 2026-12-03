# The OrbiTutor website

The one-page website is in `website/` (issue 22, phase B2). It is plain HTML and CSS. It has no build step, no scripts, no cookies and no external requests.

## Files

- `website/wrangler.jsonc`: the Cloudflare Workers config. It is an assets-only Worker (no script) that serves `website/public/`. Cloudflare returns `404.html` for a page that does not exist.
- `website/public/index.html`: the page.
- `website/public/404.html`: the "Page not found" page.
- `website/public/style.css`: the styles. The colors are the Grove palette (issue 22, phase C). Light and dark mode follow the system setting.
- `website/public/assets/orbitutor-logo.svg`: the logo in the page header, the hero and the footer. Phase D can replace it with the final icon file.
- `website/public/favicon.svg`: the tab icon. It is the logo glyph only, with no tile, and it fills about 94% of the square. The app icon has a dark tile with a wide margin, so it looked smaller than other tab icons. The glyph is Grove primary green: `#0b7a4b` in light mode and `#2fd08a` in dark mode (a `prefers-color-scheme` rule inside the SVG). A test checks these colors against `style.css`.
- `website/public/favicon.ico`: the tab icon at 16, 32 and 48 px, for browsers that ask for `/favicon.ico` by name. It has one color, `#138c58`, which has at least 3:1 contrast on light and dark tab bars. Make it again from `favicon.svg` when the icon changes.
- `website/public/_headers`: the response headers (the Content Security Policy, the referrer policy and others). Cloudflare reads this file and does not serve it. Do not add comment lines to it.
- `scripts/check-download-links.mjs`: a manual check that each desktop download exists on GitHub (see "Desktop downloads").
- `tests/website.test.ts`: checks the desktop download links, the local links and files, the files allowed in the deploy folder, the absence of external loads, the demo clip attributes, the AGPL notice, the LearnHarness credit, the link to the author's page, the headers and WCAG AA contrast.

## Preview

1. Start a local server:

   ```bash
   python3 -m http.server 8765 --directory website/public --bind 127.0.0.1
   ```

2. Open `http://127.0.0.1:8765/`.

## Host: Cloudflare Workers (static assets) on orbitutor.com

The user chose Cloudflare (2026-11-24). Cloudflare tells new projects to use Workers, not Pages, so the site uses an assets-only Worker. Requests for static files are free. The limits are 25 MiB for each file and 20,000 files.

The user registered `orbitutor.com` at Cloudflare Registrar (2026-11-29). The zone uses the Cloudflare nameservers. `website/wrangler.jsonc` attaches the domain to the Worker (`"routes": [{ "pattern": "orbitutor.com", "custom_domain": true }]`). On deploy, Cloudflare makes the DNS record and the certificate. `npx wrangler deploy --dry-run` in `website/` accepts the config (Wrangler 4.169.1, 2026-11-29).

### Deploy with GitHub Actions

`.github/workflows/website.yml` deploys the site. User decision (2026-11-29): use GitHub Actions, not Workers Builds, because the deploy must wait for the tests.

- A pull request that changes `website/` runs a Wrangler dry run. It needs no secrets.
- On `master`, the deploy starts only after the CI workflow passes for the same commit. It deploys that exact commit.
- **Actions > Website > Run workflow** on `master` deploys the current `master` again (for example after a change to the secrets).
- The workflow uses `cloudflare/wrangler-action@v4` and the Wrangler version in its `WRANGLER_VERSION` variable.
- The deploy job uses the GitHub environment `website`. User decision (2026-11-29): a merge must not change the live site by itself. The environment has a required reviewer (the repo owner) and allows only `master`. So each deploy waits for an approval.

### Approve a deploy

1. Merge the PR. CI runs on `master`.
2. When CI passes, the Website workflow starts and the job "Deploy to orbitutor.com" shows "Waiting". GitHub also sends you a notification.
3. Open **Actions > Website**, select the run, then **Review deployments**.
4. Select the `website` environment, then **Approve and deploy**. To skip this commit, select **Reject**.

Approve only after you have looked at the change. A PR's dry run shows that the config is valid; it does not show the page. Preview the page locally first (see "Preview").

To change the reviewers or the branch rule, open the repo **Settings > Environments > website**.

One-time setup (the user does these steps):

1. If you made the Worker in the dashboard first, keep it. Do not delete it.
   - In its **Settings > Build**, disconnect the Git repository. Otherwise each push deploys twice (a first dashboard build on 2026-11-29 failed).
   - The workflow deploys to the Worker named `orbitutor-website` (the `name` in `website/wrangler.jsonc`). If your Worker has another name, the workflow makes a new one, and you can then delete the old one.
2. In Cloudflare, open **My Profile > API Tokens** and create a custom token with the permission policy "Edit Cloudflare Workers". Limit it to your account and the `orbitutor.com` zone.
3. Copy the account ID from the Cloudflare dashboard.
4. In GitHub, open the repo **Settings > Environments > website**. Add the environment secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Do not add them as repository secrets: environment secrets go only to an approved deploy job on `master`, and other workflows cannot read them (user decision, 2026-11-29).
5. Open **Actions > Website > Run workflow** on `master`. When it is done, open `https://orbitutor.com/`.

If the deploy fails with an authentication or permission error, the token probably needs more rights for the custom domain. Read the error in the job log and add only the permission it names.

### Redirect www to the root domain

A Worker on `orbitutor.com` does not get requests for `www.orbitutor.com`. Add a redirect:

1. In the `orbitutor.com` zone, open **DNS** and add a proxied `A` record: name `www`, address `192.0.2.0`. The address is a placeholder; Cloudflare answers before the request goes there.
2. Open **Rules** and create a Redirect Rule from the template "Redirect from WWW to root". Use status 301 and keep the query string.

### Check after each deploy

- `https://orbitutor.com/` shows the page with a valid certificate.
- `https://www.orbitutor.com/` redirects to `https://orbitutor.com/`.
- `https://orbitutor.com/no-such-page` shows the 404 page with status 404.
- The response has the headers from `website/public/_headers` (`curl -sI https://orbitutor.com/`).

Check the dashboard field names when you do this. They come from the Cloudflare docs of 2026-11-29.

## Demos (screenshots and short clips)

Each project page shows the real app, like the LearnHarness site. Use the same rules for each project.

- Put the files in `website/public/media/`.
- Use only test data, for example the golden test data. Never record the user's real courses.
- Screenshots: WebP or PNG, with alt text that says what the screen shows.
- Clips: MP4 (H.264), 5–15 seconds, no sound, about 2–5 MB each. The limit is 25 MiB for each file. Put longer videos on YouTube as a link, or on Cloudflare R2.
- Record the iPhone app in the Simulator with `xcrun simctl io booted recordVideo demo.mov`. Record the Mac app with the macOS screen recorder (Shift-Command-5). Convert and shrink the result to MP4.
- Show a clip with this markup. It needs no script, and it respects the page's Content Security Policy (`media-src 'self'`):

  ```html
  <figure class="demo">
    <video
      src="media/teach.mp4"
      poster="media/teach.webp"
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

The Download section (`#download` in `index.html`) is like learnharness.ai/download. It shows the release version, a link to the release notes, a link to all releases, and one card for each desktop installer:

| Card                  | `data-download`  | File in the release             |
| --------------------- | ---------------- | ------------------------------- |
| macOS · Apple Silicon | `mac-arm64`      | `OrbiTutor-<v>-arm64.dmg`       |
| macOS · Intel         | `mac-x64`        | `OrbiTutor-<v>-x64.dmg`         |
| Windows               | `windows-x64`    | `OrbiTutor-<v>-x64-setup.exe`   |
| Linux · AppImage      | `linux-appimage` | `OrbiTutor-<v>-x86_64.AppImage` |
| Linux · Debian/Ubuntu | `linux-deb`      | `OrbiTutor-<v>-amd64.deb`       |

On a phone (560 px or less), only the Apple Silicon card shows. The other four are in a closed "More versions" panel (a `<details>` element, no script). On wider screens the panel has no box (`display: contents`), its four cards join the same grid, and it is always open. A browser without `::details-content` support shows the panel with its summary on all screens, so every download stays reachable.

Each link is a fixed GitHub URL: `https://github.com/cnovelles/learnharness/releases/download/v<v>/<file>`. The page has no script, so it does not ask GitHub for the latest release. The fork builds and uploads the files by hand: see `docs/fork-releases.md` in the fork.

For each new desktop release:

1. Wait until the release is published on GitHub. The files of a draft release give 404.
2. In `index.html`, change the version in the badge, in the release notes link and in the five download links.
3. Run `npx jest tests/website.test.ts`. The test fails if a link has a different version or a wrong file name.
4. Run `node scripts/check-download-links.mjs`. It fails if a file does not exist on GitHub.
5. Open a PR, merge it, and approve the deploy (see "Approve a deploy").

The install notes under the cards say how to find the Mac chip, that the Mac apps are signed and notarized, that the Windows installer is not signed (SmartScreen), and how to make the AppImage executable. Change them when the signing changes.

## Rules for changes

- Do not add a store link before the App Store listing exists. When it exists, change the test that blocks store links in the same commit.
- A desktop download link must point to a published release of `cnovelles/learnharness` (see "Desktop downloads"). A test refuses any other file download.
- Keep the LearnHarness credit in the About section and the footer, and keep the AGPL notice and the source links.
- Keep the footer link to the author's page (`https://www.christiangonzalezlopez.com`). It lists the other projects.
- Do not add scripts, analytics, web fonts or other external resources.
- Put only web files in `website/public/` (HTML, CSS, images, video, `favicon.ico`, `_headers`). Cloudflare serves every file in that folder. A test fails on any other file and on any dotfile, such as `.env`.
- Run `npx jest tests/website.test.ts` after each change.
