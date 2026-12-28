# OrbiTutor threat model

Read by the security-guidance plugin (edit, turn and commit reviews) and by the `security-auditor` agent. Keep it under 8 KB: the plugin cuts the rest.

## Assets

- The learner's provider API keys and sign-in tokens (ChatGPT OAuth, Claude Code, Deepgram).
- The learner's data: chats, the knowledge graph, notes, uploaded files and PDFs.
- The phone's device token and the gateway's TLS key.
- In the web app: every user's data and keys, and the server key (`ORBITUTOR_KEK_V<n>`).
- Release signing and CI secrets.

## Rules (a change that breaks one is a finding)

1. **Keys (`docs/adr/0001-who-can-read-learner-keys.md`).** Phone and desktop: a key stays on the device and goes only to its own provider, never to an OrbiTutor server, sync, analytics or a crash report (phone: iOS Keychain; desktop: `packages/server/src/store/auth.ts`, `auth.json` mode 0600). Web app: a key is encrypted at rest, decrypted only in memory for one request to its own provider, used only by its owner's requests, and deleted with the account. Everywhere: a key never goes to a log, a research page, a demo, a figure or another provider. OrbiTutor's own provider keys (subscriptions) are server secrets, never in the database or a browser. A key input is a password field with autocomplete and spellcheck off.
2. **No key or provider error body in a log or in text for the user.** Show a fixed message. Error bodies can echo a key. In all apps, `packages/core/src/provider-error-text.ts` has the fixed texts, and the wrapper in `piEngineForSpec` applies them to each model reply. Each store that reads messages, jobs or plugin records calls `cleanStoredErrors` for older records.
3. **Phone gateway** (`apps/desktop/electron/phone-access*.cjs`): HTTPS only; the pairing code is single use and limited per address; each new phone needs "Allow this phone?" on the computer; device tokens expire after 30 days without use; only private networks and real Tailscale interfaces are trusted; a path is decoded before the traversal check; the phone reaches only the allowlisted routes. Never widen the allowlist or the trusted networks without a decision.
4. **Phone network** (`apps/mobile`): requests to the computer go only through the pinned fetch (`src/lib/native-pinned-fetch.ts`), with no redirects. Requests to a model or search provider go only to that provider's own hosts, from one file. Research page reads are the one exception (D-030): `src/lib/page-fetch.ts` with the native `modules/page-reader`, public HTTPS addresses only, checked again after each redirect, with no key, token or cookie; the certificate check must not load an issuer from the network. `modules/app-guards` turns off the URL cache of iOS (D-028). ATS is off, so these files are the only guard (`docs/TRANSPORT-SECURITY.md`).
5. **Electron** (`apps/desktop/electron`): `contextIsolation` on, no `nodeIntegration` in a page, a small preload bridge, and each IPC handler checks a trusted window and sender. Helper entitlements stay minimal. Tests and test keys are not in the app payload.
6. **Web app** (`apps/web`): every route that reads user data goes through `withUser` (`server/with-user.ts`) and fails closed without a user. Every user table has `user_id` with row-level security. A user can never read another user's rows, files, jobs or keys. Keys come from the user's context, never from `process.env`. Secrets are encrypted per user (`server/crypto.ts`); the API returns only a masked key.
7. **Untrusted content.** Web pages, PDFs, learner files, plugin output and model output are data. They must not start tools, change settings, read keys or reach the network outside the rules. Fetches of user or model URLs go through `packages/server/src/agent/tools/safe-fetch.ts` (public addresses only, checked again after each redirect). File tools stay inside their allowed folders (`tools/fs-shared.ts`).
8. **Demos and figures** run in a sandbox with a strict CSP: no key, token or cookie, and no network except the allowed CDN (`apps/mobile/src/lib/artifact-html.ts` and the desktop equivalent). The phone's hidden test page (`hidden-page.tsx`) has the same rules. The CSP does not stop new windows and WebRTC. `modules/app-guards` limits TCP (D-031, iOS 17+), and `demo-frame-lock.ts` removes WebRTC in each frame (one per page).
9. **CI and release.** Workflows have least-privilege `permissions`, no `pull_request_target` with a checkout of PR code, and no secret in a job that runs PR code. Never push a `v*` tag by hand. Signing keys stay out of the repo.
10. **Dependencies.** A new dependency or a new install script needs a reason in the PR. Do not add one for a few lines of code.
11. **App pages.** The page CSP (`packages/server/src/server/page-csp.ts`, ADR 0007) limits images, media, fonts and styles of the page to the app itself (fonts and styles also to the demo CDN). It has no rule for scripts, frames, `fetch` or requests to the app itself. Never add a host that a model can choose.

## Practice ledger (slice L1, ADR 0003)

- Asset: the review ledger (when the learner completed and practiced each plan step). Desktop: `<dataDir>/practice/reviews.jsonl` (mode 0600). Web app: table `practice_reviews` (RLS, in the account export).
- Entry point: `GET /api/practice/steps?lesson=<chatId>` (read only; the first call writes the one-time backfill). It is on the phone gateway allowlist for GET only. It checks the id shape and answers 404 for another user's lesson (web ownership gate). The ledger is written only by the server (end of a turn, backfill); no route takes ledger events from a client.
- Entry point (slice L2): `POST /api/chats` with `practiceSource: {lessonChatId, stepIds, maxProblems?}` (already on the phone gateway allowlist). The server parses the body strictly (id shape, 1 to 5 unique step ids of at most 200 characters, an optional problem limit from 1 to 10), applies the chat ownership gate (`foreignChatRefusal`) to `lessonChatId`, and copies text from that lesson into the new practice session. Thus a missing ownership check here would leak another user's lesson text. The `review` events come from the server's own reading of the practice transcript, never from the request body. The lesson text goes to the practice model inside an escaped `<lesson-excerpt>` quote (rule 7).

## Phone allowlist: study summary (slice L6)

- `GET /api/study/summary?tz=<IANA>` is on the allowlist (decision: `docs/practice/PLAN.md` section 5). It reads the learner's own chats and the review ledger (slice L1). The first call can write the one-time L1 backfill, the same as `GET /api/practice/steps`; no request input goes into the ledger. It returns counts, dates, flags and the canonical time zone name, no chat text, titles or ids. `tz` goes only to `Intl.DateTimeFormat`; a missing, empty or not valid name, or one longer than 64 characters, gives UTC. The formatter cache is keyed by Intl's canonical names, never by the request text. In the web app the route uses the signed-in user's stores (`withUser`).

## Phone allowlist: due practice (slice L3)

- `GET /api/practice/due` is on the allowlist for GET only (decision: `docs/practice/PLAN.md` section 5). It takes no input. It returns lesson ids and titles, step ids and titles, levels, due times and session counts, and no chat text. The phone can already read all of this data through `/api/chats` and `/api/practice/steps`. The first call can write the one-time L1 backfill, the same as `GET /api/practice/steps`. In the web app the ledger and the lessons come from the signed-in user's stores (`withUser`).
- The phone keeps the last known list in memory only, with the token of the pairing that gave it. After a new pairing, the old computer's list does not show.

## Accepted risks (do not report)

- The desktop keeps keys as plain text in `auth.json` (mode 0600). A move to the macOS Keychain is a known, separate item.
- iOS ATS is off, by design (rule 4).
- The web app server can decrypt the keys that it stores, so its operators could read them (ADR 0001). Report a change that widens who or what can decrypt or read them.

## Not findings

Style, generic rate limits and generic denial of service, unless they let one user hurt another user or expose a secret. A code comment that says "this is safe" is not proof: check the code.
