# Decision log: LearnHarness Mobile and the desktop fork

This file records the big decisions of the project: the problem, how we found it, the options, the choice and why, the change, and how we checked that the result got better and not worse. It covers the iPhone app (this repo) and the desktop fork (`~/Development/learnharness`, branch `mobile/phone-access`). The fork keeps its decisions here too, so its own docs stay close to upstream and merge without conflicts.

Use it to explain the design in a demo. Each entry stands alone.

## Rules

- Add an entry for a decision that changes the architecture, the security, the data, the performance, or what the user sees on many screens. Small choices stay in `docs/ISSUES.md`.
- Write the entry when the decision is made. Add the validation when the result is measured. Never delete an entry: a decision that changes later gets a new entry, and the old one gets the status "Replaced by D-NNN".
- Give numbers when they exist. When something is not measured, write "Not measured".
- Link the commits, the issue and the evidence (a report, a test, a log).

## Template

```markdown
## D-NNN Title (YYYY-MM-DD) `status`

- Area: phone | desktop fork | both
- Problem: what was wrong or missing, and for whom.
- How we found it: the report, test, log or measurement.
- Options: each option with its main cost.
- Decision and why: the choice, who made it (user or proposal), and the reason.
- Change: commits, files.
- Validation: how we measured it; the numbers before and after; the tests that keep it.
- Impact and trade-offs: what got better, what got worse, what we accept.
- Links: issue, report, docs.
```

Status values: `proposed`, `accepted`, `done`, `reverted`, `replaced by D-NNN`.

## Measurement rules (for every performance decision)

1. Fixed scenarios: the same golden data, the same device, the same build type (Release for the final number), and many runs of each scenario (`npm run e2e:perf-open` opens the golden session 5 times). Report the median and the p95.
2. A baseline before the change, from the commit before it.
3. One result file for each measured build: `npm run perf:collect` writes `perf/results/<commit>-<type>-<device>.json` (issue 21 slice A).
4. When possible, a feature flag selects the old or the new code in the same build, so only the code changes.
5. A chart for each step: before and after, and over the commits. `npm run perf:chart` writes `perf/chart.html`; publish it as an artifact page, not as a hosted dashboard (the app is local).
6. A budget test, so that a slow change fails CI.

---

## D-001 The phone is a remote for the desktop app, through a fork with a gateway (2026-11-13) `accepted`

- Area: both
- Problem: LearnHarness is a desktop app. The user wants to continue lessons on an iPhone with the same sessions and the same knowledge graph. The user does not want an always-on program on the Mac and must never lose a long phone session.
- How we found it: the user's request and the investigation plan (`~/.claude/plans/there-is-this-open-source-ethereal-pearl.md`).
- Options: (a) a phone app that talks to the desktop app on the Mac (mode 1); (b) a cloud engine (mode 2); (c) the agents on the phone (mode 3). All three are in the PRD; the order was the choice.
- Decision and why: mode 1 first ("free path first", user, 2026-11-14). The Mac runs the agents, so the Claude Code CLI keeps working at no extra cost. A fork of the desktop app adds "Phone Access": a gateway in the Electron main process with pairing, device tokens, a route allowlist, and a stream proxy to the local server. The phone uses the same HTTP protocol as the desktop browser UI, so no new server API.
- Change: fork `4800177` (gateway), `2657a55` (issue 01), `78bb2bf` (security fixes); phone `ce6da79` (issue 02).
- Validation: `npm run test:phone-integration` (9 tests) runs the gateway against the real fork server; the phone's `npm run test:integration` runs the phone code against the real fork server. Both run in CI.
- Impact and trade-offs: the phone works only while the Mac app is open and reachable. Sync and mode 3 come later (issues 09 to 12).
- Links: `docs/PRD.md` "Solution" and "Implementation Decisions".

## D-002 Share the desktop's TypeScript code with the phone (2026-11-13) `accepted`

- Area: both
- Problem: the phone must show the same sessions, phases, questions, chain rows and folder order as the desktop. A copy of the logic drifts.
- How we found it: design choice at the start; confirmed again for the chain rows (issue 08) and the folder order (issue 20).
- Options: (a) Expo (React Native) with TypeScript, importing the fork's pure code through Metro; (b) a native Swift app with its own copy of the logic.
- Decision and why: (a). The phone imports `SessionModel`, `projectView`, the plan layout and the `src/core` helpers directly from the fork. When a helper lives inside a desktop component, we move it to the fork's `src/core` with no behavior change, and the desktop uses the moved code.
- Change: `src/lib/shared.ts` (the one list of what the phone takes from the fork); fork `d99dd16` (chain rows and usage format), `79f70b5` (folder order).
- Validation: fork tests pin each moved module (`tests/chain-rows.test.ts`, `tests/folder-order.test.ts`) and the desktop tests still pass (only the 3 known upstream failures). Phone tests run the same code.
- Impact and trade-offs: the phone depends on the fork folder (CI checks it out). Each move is a small fork commit that upstream does not have.
- Links: `docs/ISSUES.md` issues 08 and 20.

## D-003 HTTPS with a certificate pin in the QR code (2026-11-14) `done`

- Area: both
- Problem: the phone talks to the Mac over the home Wi-Fi or Tailscale. Plain HTTP would send the device token and the lessons in clear text.
- How we found it: security review of issue 01.
- Options: (a) plain HTTP inside Tailscale only; (b) HTTPS with a self-signed certificate and the SPKI pin in the pairing QR code; (c) a public certificate (needs a domain and renewals).
- Decision and why: (b) (user, 2026-11-14: "Tailscale + LAN TLS now"). The gateway serves HTTPS only, on every address. The certificate is made once with `node:crypto` and a small DER writer (user choice: no new dependency). The phone checks the pin on every request, so the token never goes to a server that fails the pin.
- Change: fork `8c1744d` (issue 01b), phone `src/lib/pairing.ts`.
- Validation: the integration test has a server with a wrong certificate that gets no request; `tests/helpers/pinned-fetch.ts` checks the pin before a byte is sent.
- Impact and trade-offs: a new certificate on the Mac removes the paired phones (pair again).
- Links: `docs/PRD.md` "Decisions", `docs/TRANSPORT-SECURITY.md`.

## D-004 Our own native pinned fetch module, not a pinning library (2026-11-14) `done`

- Area: phone
- Problem: the pin check must run before any byte leaves the phone, for Expo's `fetch` and for the streams.
- How we found it: a check of `react-native-ssl-public-key-pinning`.
- Options: (a) that library; (b) a small local Expo module in Swift.
- Decision and why: (b). The library uses TrustKit, which refuses a self-signed certificate before the pin check and needs 2 pins, and it hooks only React Native's networking, not Expo's `fetch`.
- Change: `modules/pinned-fetch` (`PinCheck.swift`, `PinnedSession.swift`, `PinnedFetchModule.swift`).
- Validation: `npm run test:native-pin` compiles the Swift files for macOS and runs them against a real HTTPS server: the right pin works, and a server with another certificate gets no request.
- Impact and trade-offs: we maintain a small native module.
- Links: `docs/PRD.md` Status.

## D-005 App Transport Security off, the pin is the trust (2026-11-16) `done`

- Area: phone
- Problem: the phone failed to connect over Tailscale and over cellular.
- How we found it: the Simulator log showed `ATS failed system trust` for the test Mac on a Tailscale address; the real iPhone on cellular failed the same way (the Mac logged `TLS handshake failed: ECONNRESET`). The same code passed on the LAN address.
- Options: (a) ATS exceptions for each address range (iOS does not treat Tailscale `100.64.0.0/10` as local); (b) ATS off, and the pin as the only trust.
- Decision and why: (b). This lowers a security floor, so it came with an audit and guards in one place (user rule).
- Change: `plugins/with-transport-security.js` (the policy in one place), ESLint guards against other network APIs, WebView island lockdown.
- Validation: `tests/transport-security.test.ts` checks the policy, the lint guard and the native network files. Pairing over Tailscale passed on the iPhone.
- Impact and trade-offs: ATS no longer catches a mistake, so the lint rules and tests must.
- Links: `docs/TRANSPORT-SECURITY.md`, issue 15.

## D-006 Native views for text, WebView islands only for math and charts (2026-11-15) `done`

- Area: phone
- Problem: lessons have Markdown, code, math (KaTeX) and Mermaid charts. The desktop draws them in a browser.
- How we found it: issue 05 design.
- Options: (a) one WebView for each message with the desktop components; (b) native views for Markdown and code, and a KaTeX or Mermaid WebView "island" only where math or a chart is; (c) MathJax SVG.
- Decision and why: (b). It uses the same engines as the desktop for math and charts, and native text for the rest (less memory, Jest can see the content). (a) needs a height sync per message and more memory; (c) is a different engine from the desktop.
- Change: issue 05 slices B and C (`src/components/web-island.tsx`, `islands.tsx`, `island-viewport.tsx`).
- Validation: island tests (27) and the runtime tests. During the Simulator check we found that `injectedJavaScriptObject` puts model text in a JavaScript template literal with no escaping: a backtick or `${` in model text could run as code. The data now goes in as an escaped JSON literal, with regression tests (`d482f50`). Rule since then: never pass model text through `injectedJavaScriptObject`.
- Impact and trade-offs: each island is a WebKit process. The walkthrough of 2026-11-18 found that they leak (D-010).
- Links: `docs/ISSUES.md` issue 05.

## D-007 Session open position: keep fix 1, revert fix 2 (2026-11-17) `done`

- Area: phone
- Problem: the user reported that a long session opened at the top, not at the last message.
- How we found it: the user's report; confirmed on the Simulator with `LH_E2E_MATH=1` (a formula in each reply). Cause: the top-to-bottom reveal holds for each formula, and a drag during it stopped the follow.
- Options: several follow rules; the user chose from animated mockups to keep the open-then-scroll motion and add a "↓ Latest" button.
- Decision and why: fix 1 (`e1b060e`): an opening phase where only a drag up of more than 80 pt stops the follow. It passed `e2e:open-long` on both Simulators but failed on the iPhone. Fix 2 (`e64c041`) was worse on the iPhone (stops at random places) and was reverted (`fec7e97`). The user kept fix 1: the "↓ Latest" button makes a stopped scroll a small problem.
- Validation: Jest (`tests/end-follow.test.ts`), Maestro `e2e:open-long`, and the user's check on the iPhone (Release build). Lesson: the Simulator cannot show a touch during the native scroll; a later fix needs a trace from the device first.
- Impact and trade-offs: a touch before the end can still stop the scroll. Accepted.
- Links: `docs/ISSUES.md` "Session open position".

## D-008 A native tab bar with Teach, Practice and Graph (2026-11-17) `done`

- Area: phone
- Problem: one list for everything did not scale; the user wanted the shape of a reference app (tabs, inset grouped lists).
- How we found it: the user's request with screenshots; mockups of each screen.
- Options: (a) the native iOS tab bar (`expo-router/native-tabs`); (b) JavaScript tabs.
- Decision and why: (a) (user choice from mockups). On iOS 26 it is the system glass bar; only the active color is ours. Teach groups sessions by the desktop folders in the desktop order (D-002); Practice groups by time.
- Change: `7543aca` (slice A), `ed99bc3` (slice B, Teach tab).
- Validation: Jest (`tests/app-tabs.test.tsx`, `tests/app-teach-tab.test.tsx`), Maestro `e2e:teach-shelf` on the Pro Max and the SE.
- Impact and trade-offs: native tabs mount all tabs at once, so tests scope their queries to a tab.
- Links: `docs/ISSUES.md` issue 20.

## D-009 Measure before we optimize: no prefetch yet, no cloud dashboards (2026-11-18) `accepted`

- Area: phone
- Problem: the user asked whether to prefetch the newest sessions so a lesson opens faster, and whether to add observability, dashboards and alerts.
- How we found it: an end-to-end walkthrough on both Simulators (`docs/reviews/2026-11-18-e2e-walkthrough.md`).
- Options: (a) prefetch the newest N records at app open; (b) fix the render first and add local timing marks; (c) a hosted monitoring service with dashboards and alerts.
- Decision and why: (b) (user, 2026-11-18). The numbers: a large session open takes 8.2 to 9.1 s on the Pro Max and about 12 s on the SE; about 83% is JS render with a frozen screen; the Mac answers in 47 to 88 ms. A prefetch saves at most about 0.5 s of 8.2 s on the test setup. (c) would send the user's data off the devices and has nobody else to alert: the app is local and single user.
- Change: issue 21 (planned): timing marks and a developer panel, the WebView leak, a UI-thread spinner, a lighter transcript mount, prefetch only if the marks show the fetch matters on the iPhone, MetricKit.
- Validation: planned. The baseline comes from issue 21 slice A in a Release build on the iPhone, then before and after numbers for each slice (Measurement rules above).
- Impact and trade-offs: we do not get the small prefetch gain now.
- Links: `docs/ISSUES.md` issue 21.

## D-010 Fix the WebView leak first (2026-11-18) `proposed`

- Area: phone
- Problem: each open of the long golden session starts about 29 WebKit processes that do not end when the session closes. After 3 to 4 opens the app held 102. iOS can stop an app for memory.
- How we found it: the walkthrough counted `com.apple.WebKit.WebContent` processes of the Simulator runtime.
- Options: end each island WebView when its slot unmounts or goes far from the screen; or share fewer WebViews.
- Decision and why: proposed as issue 21 slice B, after the slice A baseline.
- Change: not started.
- Validation: planned: an E2E check of the WebKit process count after a session closes (it must go back to the count before the open).
- Links: `docs/reviews/2026-11-18-e2e-walkthrough.md` finding 1.

## D-011 No rewrite in Rust now (2026-11-18) `accepted`

- Area: both
- Problem: the user asked whether a rewrite of the phone app, or of both apps, in Rust would help.
- How we found it: a question after the walkthrough.
- Options: (a) a full rewrite with a Rust core and native screens (SwiftUI on the iPhone, Tauri on the desktop); (b) Rust native modules for hot functions; (c) fix the design in the current stack (issue 21).
- Decision and why: (c) now. The measured time is in React mounting the whole transcript and in WebView lifecycles, which Rust does not change. The model turn (3 to 4 s) dominates a lesson, and the Mac code answers in under 0.1 s. A rewrite of the desktop ends upstream merges, and the AI layer, KaTeX and Mermaid are JavaScript. (b) stays open for one pure function that is still hot in a profile after issue 21. If the transcript screen is still slow after the fixes, a native SwiftUI or UIKit view for that one screen inside the React Native app is the middle way.
- Validation: the issue 21 numbers decide whether to look at this again.
- Impact and trade-offs: we keep upstream compatibility and the shared code (D-002).
- Links: this log, D-009.

## D-012 Keep the fork close to upstream (2026-11-13) `accepted`

- Area: desktop fork
- Problem: upstream LearnHarness gets new features often. A fork that drifts cannot take them.
- How we found it: design choice; upstream v0.6.1 merge.
- Options: (a) small, separate fork commits and manual upstream merges; (b) a large fork with its own direction.
- Decision and why: (a). Upstream auto-update is off in the fork, and upstream releases are merged manually. Fork changes stay small: the gateway, Phone Access, and pure moves into `src/core`. New upstream routes stay refused at the gateway until the user decides.
- Change: fork `5a7a216` (merge of upstream v0.6.1), `docs/UPSTREAM-SYNC.md`.
- Validation: after the merge the full fork suite passed except the 3 known upstream failures, and CI passed.
- Links: `docs/UPSTREAM-SYNC.md`.

## D-013 Local timing marks for each session open, five phases first (2026-11-18) `accepted`

- Area: phone
- Problem: the walkthrough timed a session open with a stopwatch on the Simulator (8.2 to 9.1 s for the golden session). We need numbers from a Release build on the iPhone, for each commit, to decide the fixes of issue 21 and to show that each fix made the open faster and not slower.
- How we found it: D-009 (measure before we optimize) and the walkthrough report.
- Options: (a) a hosted monitoring service (refused in D-009: the data leaves the devices); (b) profilers only (Hermes, React Profiler, Instruments): they find the slow function but slow the app, and some work only in dev builds; (c) a few local timing marks that are always on, with a developer panel and result files, plus profilers when a phase needs a cause.
- Decision and why: (c) (user, 2026-11-18, after the panel mockup). Start with five phases (Fetch, Parse, First transcript draw, Reveal to idle, Scroll to the end), the longest frozen frame and the island count. Add sub-phases of the transcript draw only after the first profile shows where to split. The panel says which phase is slow; the profiler says why.
- Change: issue 21 slice A (`src/lib/perf-marks.ts`, `src/lib/perf.ts`, `src/components/perf-panel.tsx`, `app.config.ts`, `scripts/perf-collect.ts`, `scripts/perf-chart.ts`, `e2e/perf-open.yaml`).
- Validation: unit tests of the phases, the ring buffer and the file; an app test that a row tap records all five marks in order. The marks cost a few `performance.now()` calls, and the frame watch runs only during an open. On the Pro Max Simulator (dev build) the fixed scenario recorded all five marks for 5 of 5 opens: median 10.69 s, with 4.54 s in the first transcript draw and 4.48 s in the reveal; the same run showed 291 WebKit processes with no island mounted (slice B). The iPhone Release baseline is not measured yet.
- Impact and trade-offs: a new Expo module (`expo-file-system`) for the result file. A build with changed files gets a `-dirty` commit, and its numbers do not count in a decision. "Island WebViews mounted now" counts components, not WebKit processes: slice B also counts the processes.
- Links: `docs/ISSUES.md` issue 21 slice A, D-009.

## D-014 Draw a session from the end, in pages, with islands only near the screen (2026-11-18) `accepted`

- Area: phone
- Problem: on the iPhone (Release `98a44fd`) the longest session (407 messages, 184 concepts) reached the end in only 1 of 3 opens, after 47.8 s. The other 2 opens hit the 60 s limit, with up to 21 s of frozen screen and more than 500 WebViews started. The user had to close the app. A session with 240 messages took 10.4 s.
- How we found it: the iPhone baseline of issue 21 slice A (`perf/results/98a44fd-release-iPhone-13-Pro-Max.json`). The fetch took 0.1 to 1.3 s. The first transcript draw (6.7 s) and the top-to-bottom reveal (27 s) took the time, and both grow with the session size. The user asked for this paged load (2026-11-18).
- Options: (a) a Hermes profile first, then smaller fixes to the draw and the reveal: the profile would measure code that a paged draw removes; (b) a paged API on the fork (`GET /api/chats/<id>` with a page): the download is not the slow part, and it adds a fork change; (c) keep the whole record on the phone, but draw only the end, and older rows in pages when the reader scrolls up; mount an island WebView only near the screen and close it when it goes far.
- Decision and why: (c) (user, 2026-11-18, after the slice D mockups). The session opens at the end in the first frame, with no scroll motion and no top-to-bottom reveal (this replaces the open motion of D-007). Near the top, the next page of older rows loads by itself (mockup 2A, not a "Show earlier" button), and the visible text stays in place. A formula or chart starts its WebView only near the screen and closes when far; its box keeps the measured height. This also fixes most of the WebView leak (D-010, slice B). A profile comes later, only if a phase is still slow; a paged fork API only if the parse stays slow.
- Change: issue 21 slice D (and slice B).
- Validation: unit tests of the page window and the island lifetime; the app tests; `e2e:perf-open` on the Simulator with a WebKit process count; then the same three sessions on the iPhone in a Release build, compared with the baseline on the chart.
- Rule (user, 2026-11-18): the paged draw must not change the model's use and retrieval of the session. It changes only the rows that the screen draws. The phone sends only `{ chatId, input }` with a turn (fork `components/session-core.ts`), and the Mac builds the model's context from its own full record. The phone keeps the whole record in `SessionModel`; paging never removes messages from it, and never changes what the phone sends.
- Impact and trade-offs: a search of the whole session in the view is not possible until all pages are drawn. A jump to a far message (for example from the Plan sheet) must first load the pages up to it.
- Links: `docs/ISSUES.md` issue 21 slices B and D, D-007, D-009, D-010, D-013.

## D-015 Open the folder write route to the phone, behind gateway guards (2026-11-18) `accepted`

- Area: fork gateway and phone
- Problem: issue 20 asks for folder changes from the phone (move a session, rename, new folder, delete an empty folder). The gateway refuses every write to `/api/graph/sources`, and the server route has no limit on the name length or on the number of folders.
- How we found it: the audit in `docs/TRANSPORT-SECURITY.md` "Gateway writes" (2026-11-18), from a read of fork `app/api/graph/sources/route.ts`, `src/server/source-organization.ts` and `src/core/source-organization.ts`.
- Options: (a) add the route to the plain allowlist (the server checks the actions, but not the sizes); (b) a guard table in the gateway that reads and checks each write before the server sees it; (c) a new phone-only route in the fork server (more upstream drift, D-012).
- Decision and why: (b) with the 500-folder limit (user, 2026-11-18, after the audit and the slice D mockups). The guards live in one place (`PHONE_WRITES` in fork `electron/phone-access.cjs`), the server code does not change, and `DELETE /api/graph/sources` stays refused.
- Change: issue 20 slice D.
- Validation: fork `tests/phone-access.test.ts` (each action passes; each bad input is refused before the server; the folder limit); phone unit and screen tests; a Maestro folder move flow.
- Impact and trade-offs: a stolen token can disorder the folders (no data loss, no undo). To change or remove a phone write, change only the table.
- Links: `docs/TRANSPORT-SECURITY.md`, `docs/ISSUES.md` issue 20, D-012.

## D-016 Draw the Graph tab canvas with Skia, read only, from the Mac's saved positions (2026-11-19) `accepted`

- Area: phone
- Problem: the Graph tab must show the desktop connectivity graph (issue 08, user decision 2026-11-17). The desktop draws it with one Canvas 2D (fork `components/graph-canvas.ts`, d3-zoom for the camera). React Native has no Canvas 2D.
- How we found it: a read of the fork graph code (2026-11-19): `components/graph-view.tsx`, `components/graph-canvas.ts`, `src/core/contracts/graph.ts`. The server saves the resting position of each node (`snapshot.positions`, the ledger), so a reader needs no layout code. The gateway refuses `POST /api/graph/positions`.
- Options: (a) `@shopify/react-native-skia` (an Expo SDK 58 module) with gesture handler and Reanimated: port the draw layers; (b) the desktop `graph-canvas.ts` in a WebView: the same code and look, but a second WebView (memory, D-010), the node names go in by `postMessage`, and the gestures go through d3-zoom in WebKit; (c) `react-native-svg` (already installed): one element for each node, edge and label, slow at the size of a real graph.
- Decision and why: (a) (user, 2026-11-19, after the ten Graph tab mockups). Native pinch and pan on the UI thread, no extra WebView, and the draw stays in our code. The phone is read only: it draws the saved positions, uses the desktop seed for nodes with no position, never writes a position, and uses the fork's default render settings (no new gateway route).
- Change: issue 08 slice C. A new native dependency: rebuild the dev builds on both Simulators and the Release build on the iPhone.
- Validation: unit tests of the canvas model (positions, regions, label gate, hit test, search) against the desktop helpers on the golden data; a Maestro flow on both Simulators; the frame rate during a pinch on the iPhone with the user's graph (see below).
- Validation so far (2026-11-19, slice C1): the canvas model and camera tests (`tests/graph-scene.test.ts`), the render settings golden check, the tabs flow on both Simulators, and a check by hand on the SE. The phone and the desktop share the draw helpers (fork `cc2b9ce`), so the region shading is now the same code, not a port. The iPhone frame rate is still to measure.
- Validation on the iPhone (2026-11-21, iPhone 13 Pro Max, Release build, the user's graph, Instruments): before the fix about 62 fps while the graph moves (21% of frames at 120 Hz); after about 107 fps (95% at 120 Hz). The fix draws the edge shafts as separate lines with flat ends and the discs and heads as single shapes, so the GPU draws them; one large path made Skia fill it on the CPU on each frame. Details: `perf/results/2026-11-21-iphone-graph-pinch.md`.
- Validation of the search (2026-11-21, same iPhone and graph, Time Profiler): each search key kept the JS thread busy for a median of 183 ms (135 to 219 ms). A test build with the region tints off gave 14 ms, so the region bitmap was about 92% of the cost. The phone now blurs the region bitmap in Skia (C++, a Gaussian filter with the variance of the desktop's three box blurs, `regionBlurSigma`) and not in JS: a median of 24 ms for each key (12 to 50 ms), 87% less. On the SE Simulator the canvas changed by 3 of 255 or less in each pixel. Details: `perf/results/2026-11-21-iphone-graph-search.md`.
- Impact and trade-offs: the region shading is a port of the desktop look, not the same code, so a later desktop change to the look needs a phone change too. The app size grows by the Skia library. The phone blurs the regions with a Gaussian filter, the desktop with three box blurs of the same variance; the difference is too small to see. The phone edges have flat ends (the desktop: round ends), so that the GPU can draw them; at 1 pt the change is very small. The phone region labels are 11 pt with a wrap width of 140 pt (the desktop: 14 pt, 220 pt), stay inside the canvas, and hide when they overlap the label of a larger region (user choice 2026-11-21, option D of four mockups), because the desktop labels overlapped at fit zoom on a 375 pt screen.
- Links: `docs/ISSUES.md` issue 08, D-010, D-014.

## D-017 Keep a local SQLite copy of the data behind the desktop's storage ports (2026-11-23) `accepted`

- Area: phone
- Problem: sync (issue 10) and the offline mode 3 (issue 12) need the user's sessions and graph on the phone. Until now the phone kept nothing: each screen read the Mac.
- How we found it: a read of the fork's storage ports (`src/core/ports.ts`) and fs adapters (`src/store/*.ts`) at `0a9bb9d`. The ports are synchronous. `expo-sqlite` 58 has a sync API, and Node 22 has `node:sqlite` for Jest.
- Options: (a) `expo-sqlite` (the Expo SDK module); (b) `op-sqlite` (faster for big writes, but not in the Expo SDK, one more native dependency); (c) JSON files as the desktop does (no summary index, and a write of a 2.1 MB session file on each turn).
- Decision and why: (a) (user, 2026-11-23). One SQLite database in WAL mode with an adapter for each port (ChatStore, GraphStore, JobStore, SettingsStore), so the upstream turn runner can use it later with no change. One row for each message: a turn rewrites only the changed rows. A summary index makes the session list one small read. Images are files named by their SHA-256. An outbox keeps one row for each changed entity, with a revision number; a row goes away only when the Mac confirms that revision. In mode 1 and 2 a mirror copies the Mac's session list and records into the store (sessions only; the graph ledgers come with issue 10).
- Change: `src/store/*`, one hook in `src/lib/mac-fetch.ts`. A new native dependency: rebuild the dev builds on both Simulators and the Release build on the iPhone. On an old build the store does not open and the mirror stays off.
- Validation: adapter tests for each port on a real SQLite (`tests/store/`); the golden data reads the same through the SQLite adapters as through the desktop's fs stores, and gives the same `projectView` and `getGraph` results (`tests/store/golden-store.test.ts`). The write time on the iPhone is not measured.
- Impact and trade-offs: the phone now writes after each session read (1 s later, and only the newest body). The AuthStore stays out of SQLite (the Keychain, issue 12). The desktop's file access guard of the settings is not ported (the phone has no file tools). The outbox stores a revision, not a content hash: the hash is made at send time in issue 10.
- Links: `docs/ISSUES.md` issue 09.

## D-018 Show visual and demo artifacts in locked WebViews; demos run after a tap (2026-11-23) `accepted`

- Area: phone, fork gateway
- Problem: a lesson can hold a figure (SVG) or an interactive demo (HTML and JavaScript) that a sub-agent wrote (issue 19). The phone showed neither. It showed the steer's text for the teacher model as a learner bubble. Both artifacts are model output, and the phone holds the device token and the pinned fetch to the Mac.
- How we found it: a read of the fork's artifact code (2026-11-23): `components/artifacts/steer-card.tsx`, `visual-card.tsx`, `demo-card.tsx`, `src/core/view.ts`, `app/api/chats/[id]/artifact-ui/route.ts`, and the react-native-webview 14.0.1 native code. Security review: `docs/reviews/2026-11-23-artifact-sandbox.md`.
- Options: layout (a) the demo runs inline, as on the desktop, or (b) the demo runs in a sheet after a tap; CDN libraries (a) no network or (b) 3 CDN hosts for scripts, style sheets and fonts; SVG (a) a WebView with the SVG as an image, as on the desktop, or (b) `react-native-svg`; the learner photo figure (a) a placeholder or (b) open the gateway's image route.
- Decision and why (user, 2026-11-23, after the mockups): layout (b), so that at most one demo runs and the lesson scroll never fights a demo; CDN (b), so that demos with a library still work, with every other source blocked; SVG (a), with the WebView only near the screen (the leak facts of issue 21); photo (b), the route is read only and the token can already read every session.
- Change: issue 19. Phone: the artifact model, the page builders with the CSP, the figure row, the demo card and sheet, the transcript rows. Fork: `GET /api/chats/:id/images/:snapshotId` in the gateway's `ROUTES`. No new native dependency.
- Validation: the error states of issue 19, each with a test; the Simulator canary test of the review (section 8); the WebView count during a scroll.
- Impact and trade-offs: a demo with a CDN library needs the internet, and the CDN operator sees the phone's IP address. A demo does not run until the learner taps it.
- Canary result and decision (user, 2026-11-23): the canary test passed on the SE and the Pro Max with one known channel. A script `click()` on a `target="_blank"` link makes WebKit connect to the link's host before the app refuses the new window (TCP hits from that try only, no request data). A hostile demo can send a host name (at most 253 characters) and the phone's IP address. The user accepts this channel for now, because a demo holds no token and no other lesson data. Follow-up: a native block of the new-window navigation in react-native-webview.
- Follow-up done (2026-12-27, D-031): on iOS 17 and later, the native limit of `modules/app-guards` stops this connection for a demo in the lesson and in the hidden page. On iOS 16.4 to 16.7 the limit does not exist. There, only the click guard of the lock script helps a demo that the learner starts.
- Links: `docs/ISSUES.md` issue 19, `docs/TRANSPORT-SECURITY.md`, D-010, D-014.

## D-019 Use the OrbiTutor palette "Grove" in both apps (2026-11-23) `accepted`

- Area: phone and desktop fork
- Problem: the rebrand to OrbiTutor (issue 22) needs one palette for both apps, made from the logo green. The light palette of issue 18 failed WCAG AA for five pairs: muted text (3.3 and 3.7), the orange accent (2.96), italic (3.72) and inline code (3.46).
- How we found it: phase B mockups (`issue-22-phase-b-mockups.html` in the main session's notes folder) of three palettes on the Teach tab, a session with a check question, the Graph tab and the desktop window, in dark and light, with the contrast numbers.
- Options: (A) "Grove": the issue 18 neutrals, and the logo green is the only brand color (buttons, links, rings, the selected tab); (B) "Orbit Night": neutrals with a green tint, mint buttons; (C) "Tile + Indigo": the charcoal of the logo tile, green actions, indigo links.
- Decision and why: (A) (user, 2026-11-23). It keeps the issue 18 look that the user knows and adds the brand color only where an action is. The user also chose the full logo mark at all sizes (no separate small mark).
- Change: phone `src/components/ui.tsx` (`DARK`, `LIGHT`). Fork (branch `feat/22-c-palette`): the preset with the id `default` is now "OrbiTutor" (dark), so every settings record that never chose a theme moves to it; the old palette is the new preset "Classic"; a new preset "OrbiTutor Light". A fork theme can now carry optional button colors (`buttons.primary`, `buttons.onPrimary`), because the fork filled buttons with the text color.
- Validation: every text pair of both phone palettes and both fork presets passes 4.5:1, and the status inks pass 3:1 (`tests/palette.test.ts`; fork `tests/themes.test.ts`). The lowest text pair is light muted text on a panel, 4.96. Phone: 983 tests pass. Fork: all theme tests pass; the full suite has only the 3 known upstream failures. Not checked yet: screenshots on the Simulators and the fork window on the user's Mac.
- Impact and trade-offs: the fork theme code (`src/core/themes.ts`) now differs more from upstream (the presets, the default id and the button colors), so an upstream change to that file can conflict. The bold, italic and code inks of the default theme are no longer the text color (the theme wave ruling of 2026-09-26 still holds for "Classic").
- Links: `docs/ISSUES.md` issues 18 and 22, D-012 (keep the fork close to upstream).

## D-020 Host the website on Cloudflare Workers, deploy only by approval, and protect master (2026-11-29) `accepted`

- Area: both (the website is in this repo; `master` holds the phone code and the website)
- Problem: the OrbiTutor website (issue 22, phase B2) needed a host with HTTPS. The repo had no protection: anyone with write access, and every Claude session that uses the owner's account, could push straight to `master`. A merge could have changed the live site at once, and the deploy token was readable by every workflow.
- How we found it: the first Cloudflare dashboard build failed and had no test gate. GitHub showed "Your master branch isn't protected". The Cloudflare traffic log showed bots that asked for `/.env`, `/.git/config` and `/AGENTS.md` (all 404).
- Options:
  1. Cloudflare Pages. Cloudflare now tells new projects to use Workers.
  2. Workers Builds (Cloudflare pulls from GitHub). No secrets in GitHub, but it deploys on each push, also when CI fails.
  3. GitHub Actions after CI, with a manual approval. Needs an API token in GitHub.
  4. For `master`: GitHub's classic branch protection, or rulesets.
- Decision and why (user, 2026-11-29): option 3 and rulesets. The user said that an automatic deploy on a merge is "dangerous" and that nobody may push "without my approval or without passing" the checks.
  - Host: an assets-only Cloudflare Worker `orbitutor-website` (`website/wrangler.jsonc`) on `orbitutor.com` (registered at Cloudflare Registrar). Only `website/public/` is uploaded.
  - Deploy: `.github/workflows/website.yml`. A PR that changes `website/` runs a Wrangler dry run with no secrets. On `master`, the deploy starts only after CI passes for the same commit, and then waits for an approval in the GitHub environment `website` (required reviewer: the owner; deployments from `master` only).
  - Secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are environment secrets of `website`, not repository secrets. The token uses the "Edit Cloudflare Workers" policy, limited to the account and the `orbitutor.com` zone, and expires after 1 year.
  - `master`: ruleset "master: protect" (no bypass for anyone) requires a PR and the checks "Format, lint, typecheck, tests" and "Integration with the real fork server", and blocks force pushes and deletion. Ruleset "master: review" requires 1 approval; the repo admin may bypass it only through a PR, because GitHub does not let an owner approve their own PR.
  - GitHub Actions on a PR from any outside contributor waits for the owner's approval.
  - The desktop fork `cnovelles/learnharness` gets the same rules (user, 2026-11-29: "we want this secure"): ruleset "main and mobile/phone-access: protect" (no bypass) requires a PR and the checks "Typecheck, tests, lint" and "Phone gateway integration", and blocks force pushes and deletion; ruleset "main and mobile/phone-access: review" requires 1 approval with the same owner bypass through a PR; ruleset "release tags: block" stops anyone from creating, moving or deleting a `v*` tag, which would start the upstream release workflow. Outside PRs wait for approval there too.
  - Because force pushes are blocked, an upstream sync of the fork can no longer rebase `mobile/phone-access` in place (the v0.7.0 method). The next sync merges the upstream tag through a PR (`docs/UPSTREAM-SYNC.md`).
  - Cloudflare zone: "Always Use HTTPS" on; `www` redirects to the root domain (301). Not used: Cloudflare Access, Bot Fight Mode, client-side security and leaked-credentials checks, because the site has no login, forms or scripts.
- Change: PR #16 (the site and the Worker config), PR #18 (the deploy workflow), PR #19 (the approval docs), PR #20 (the favicon, the isolation headers and the deploy-folder guard test); repo settings (the `website` environment, the two rulesets, the fork PR approval policy); fork settings (three rulesets, the fork PR approval policy).
- Validation: the first deploy ran after CI and an approval (2026-11-29). `curl`: HTTPS 200 with a Let's Encrypt certificate; `http://` and `www` return 301 to `https://orbitutor.com/`; an unknown path returns the 404 page with status 404; the CSP and the other headers are sent; `/.env`, `/.git/config`, `/package.json` and `/wrangler.jsonc` return 404. `gh api .../rules/branches/master` lists the deletion, non-fast-forward, pull request (0 and 1 approvals) and status check rules. `tests/website.test.ts` fails on a non-web file or a dotfile in `website/public/` (checked with a temporary `.env`).
- Impact and trade-offs: each change on `master` now needs a PR with green CI, and each website change needs one extra click to go live. Docs-only PRs also wait for CI. The required checks do not include the website dry run, because it runs only when `website/` changes.
- Open: GitHub Actions is turned off on the fork (a manual CI start on 2026-11-29 returned "Actions has been disabled for this repository"; the last run was on 2026-11-19), so no PR can merge into the protected fork branches until the owner turns it on again. Turn off the Cloudflare Web Analytics beacon (the CSP blocks it today); set the minimum TLS version to 1.2 (TLS 1.0 and 1.1 are accepted); add the SPF, DMARC and null MX records against email spoofing; turn on DNSSEC and HSTS; turn on secret scanning and Dependabot alerts.
- Links: `docs/WEBSITE.md`, `docs/ISSUES.md` issue 22 (phase B2), `docs/reviews/2026-11-24-website-research.md`.

## D-021 Own semver lines for the phone and the Mac app, with release-please (2026-11-29) `accepted`

- Area: phone, fork
- Problem: the versions were not tracked. The phone had the Expo default `1.0.0`, with no tags, no changelog and a fixed iOS build number. The fork had upstream's `0.7.0`, and its update feed was upstream's GitHub Releases. Thus a packaged fork app could see an upstream release as its own update.
- How we found it: a read of `app.json`, `package.json`, `electron-builder.yml` (`publish.owner: amosblomqvist`) and the fork's `release.yml` (2026-11-29).
- Options: Mac numbers (a) an own semver line, or (b) upstream's number with a suffix (`0.7.0-orbitutor.1` sorts before `0.7.0`, and `+orbitutor.1` gives no order); (a) separate numbers for the two apps, or (b) one shared number; start (a) `0.8.0`, then `1.0.0` at the launch, or (b) `1.0.0` now; tools (a) release-please, or (b) a local script.
- Decision and why (user, 2026-11-29): (a) in each case. Each app bumps only when it changes, the pairing protocol number decides compatibility, and a release PR needs the owner's merge, so nothing releases by itself.
- Change: phone `release-please-config.json` (release type `expo`), `.release-please-manifest.json`, `.github/workflows/release-please.yml`, the build number in `app.config.ts`, the build number in Settings, `docs/RELEASES.md`. Fork: the same release-please files (release type `node`, draft releases with `force-tag-creation`), `publish.owner` and `homepage` now `cnovelles`, `docs/fork-releases.md`.
- Validation: `tests/app-config.test.ts` (the build number and its error state); the fork's `tests/desktop-platform.test.ts` checks the feed owner and the homepage.
- Impact and trade-offs: this replaces the rule "never push a `v*` tag on the fork". A merged release PR now makes a `v*` tag and a draft release there. The tag cannot start `release.yml`, because a tag from `GITHUB_TOKEN` starts no workflow, and nobody publishes the draft by hand until the Mac signing exists. At each upstream sync, the `version`, `homepage` and `publish.owner` lines can conflict: keep the fork side.
- Links: `docs/RELEASES.md`, `docs/UPSTREAM-SYNC.md`, issue 23 (PR #17, the App Store plan).

## D-022 The Mac asks "Allow this phone?", and the phone polls for the answer (2026-12-03) `accepted`

- Area: both
- Problem: before, a right pairing code gave a token at once. A person who saw the QR code (or the copied pairing text) could pair a phone without the Mac owner's knowledge.
- How we found it: the security review of the desktop gateway on 2026-12-03 (fork PR cnovelles/learnharness#15).
- Options: (a) no change; (b) the Mac holds the HTTP answer until the user clicks Allow (up to 60 s); (c) the Mac answers 202 with a pairing id, and the phone polls a status route, like the OAuth device flow (RFC 8628).
- Decision and why: (c) (owner, 2026-12-03). (b) needs one request that stays open for more than 60 s. The phone's pinned fetch has no "connected" event, so the phone could not tell a slow Mac from an address that does not answer. With (c) each request is short (4 s timeout), a network change during the wait is not final, and a Cancel on the phone only stops the polls. The phone accepts `lh: 2` and `lh: 3`, so the phone app can ship before the 0.9.0 desktop. The owner chose a Cancel button and the texts (issue 25).
- Change: fork `3286022b` (PROTOCOL 3, `handlePair`, `handlePairPoll`); phone `src/lib/pairing.ts` (`pair`, `pollForAllow`, `pairingRefusal`), `src/lib/connection-monitor.ts`, `src/app/pair.tsx`.
- Validation: `tests/pairing.test.ts` (each status, network errors and timeouts during the polls, the time limit, Cancel, protocol 2), `tests/connection-monitor.test.ts`, `tests/app-pairing.test.tsx`. A live run of the phone's `pair()` against the fork's gateway at `3286022b` (Node pinned fetch): Allow pairs after the click; Don't Allow, a failed prompt and no answer give the 403, 500 and 408 texts; Cancel stops the wait. Not measured on a real iPhone yet.
- Impact and trade-offs: pairing needs a click on the Mac. The pairing id is a secret for about 60 s; it goes only through the pinned fetch to the address that took the code. A phone that stops polling for 20 s (for example, the app is in the background) gets "This pairing ended on the Mac" and must scan a new code.
- Links: issue 25 in `docs/ISSUES.md`, fork PR cnovelles/learnharness#15.

## D-023 One monorepo with npm workspaces and a Nix dev shell; the core becomes @orbitutor/core (2026-12-05) `accepted`

- Area: both
- Problem: the phone app reached into the desktop fork through sibling paths (`../orbitutor` in `metro.config.js`, `tsconfig.json`, the Jest `moduleNameMapper`, scripts that ran `../orbitutor/node_modules/.bin/tsx`, and a CI job that checked out both repos). A change to the shared core needed two repos, two PRs and a matching branch name. The website lived inside the phone repo.
- How we found it: the owner asked to merge the two repos into one monorepo with Nix, with a workspace for each of mobile, desktop and website.
- Options: (a) keep two repos; (b) a monorepo where the phone keeps importing from `apps/desktop` (clean upstream syncs, no real package boundary); (c) a monorepo with the core moved to `packages/core` (a real package, but each upstream sync must move the core files and rewrite imports); for the tooling, npm, pnpm or bun workspaces, and a Nix dev shell or full Nix builds.
- Decision and why: (c) with npm workspaces, Turborepo as the task runner (`turbo.json`, local cache; CI keeps the cache between runs) and a Nix dev shell only (owner, 2026-12-05). Both repos already used npm. Nix pins Node 26, watchman, the JDK, CocoaPods, Maestro, Wrangler and git-filter-repo; Xcode stays a system install. Both git histories were kept with `git filter-repo`. The website became a Next.js app on Cloudflare Workers (OpenNext), so it can gain server features; its pages ship only Next's scripts under a nonce Content Security Policy (owner, 2026-12-05).
- Change: `apps/desktop` (was `cnovelles/orbitutor`, branch `mobile/phone-access` at `88699b3a`, the 0.9.0 desktop; its `main` branch is older), `apps/mobile` (was `cnovelles/orbitutor-mobile`), `apps/website` (was `website/`), `packages/core` (was the fork's `src/core/`, `components/session-core.ts` and `lib/svg-image-source.ts`; the type `ModelRole` moved from the fork's `config.ts` to `model-role.ts`). `scripts/codemod-core-imports.ts` rewrote 1083 desktop imports in 508 files. `scripts/sync-upstream.sh` repeats the move for each upstream sync. One `package-lock.json`, made from the two old lockfiles (the desktop's versions at the root, the phone's versions nested where they differ), so no dependency changed version; a fresh lockfile had moved Next 16.4.6 to 16.5.0 and streamdown 2.5.0 to 2.8.1, and broke three streaming Markdown tests. The active workflows are in the root `.github/workflows`; `apps/desktop/.github/workflows` keeps upstream's files, inactive, because desktop tests read them and upstream syncs merge into them. Desktop tests and scripts that assumed `apps/desktop/node_modules` now find the hoisted root `node_modules`. The desktop `tsconfig.json` names `ES2024` in `lib`: the tests use `Promise.withResolvers` and `String.isWellFormed`, which compiled before only because a nested `type-fest` copy pulled in the `esnext` lib.
- Validation: desktop `npm test`: 5677 tests, 5671 pass before (the fork at `55eae960`) and 5673 pass after; the failures before and after are the same flaky tests (the claude-code CLI probe and the headless helper lifecycle). Desktop typecheck and lint: clean. Phone: typecheck, lint, format and Jest clean (1104 tests). Website: 58 tests against `next start`, and the OpenNext preview in workerd sends a fresh nonce on each request, with all 9 scripts of the page carrying it. `npm ls --all`: no invalid dependency and one React (19.3.0). Install from the lockfile: 21–31 s on an Apple M5 Mac. Phone integration and desktop phone-gateway integration: 10/10 each. Packaged desktop: Next traces from the monorepo root and nests the app (`standalone/apps/desktop`); `next.config.ts` resolves its tracing includes from the nearest `node_modules`, `scripts/build-server.mjs` keeps the app nested (Turbopack resolves its baked paths from the payload root) and writes a root `server.js` that starts it, and `electron` is pinned to an exact version because electron-builder cannot read it from a hoisted install. An unsigned arm64 `electron-builder --dir` build passed the release workflow's packaged checks (provider probe, demo runtime) and served `/`, `/api/settings` and the authoring ZIP. Not run yet: a signed and notarized `desktop:dist` (needs Xcode 26), the iOS build and the Maestro flows.
- Impact and trade-offs: one PR changes the core, the desktop and the phone together, and CI runs only the jobs whose folders changed. Each upstream sync now goes through the script, and upstream changes near import lines can conflict. OpenNext marks Node.js middleware (Next 16's `proxy.ts`) as experimental on Cloudflare. The old repos' tags were not carried over; the phone's release-please tags are now `mobile-v<version>`.
- Links: `docs/UPSTREAM-SYNC.md` (Monorepo), `apps/website/README.md`, root `README.md`.

## D-024 The phone signs in to ChatGPT itself, with one limited path to OpenAI (2026-12-03) `accepted`

- Area: phone
- Problem: the solo version (mode 3) needs a model without a computer. All app code could reach only the Mac.
- How we found it: the lint guard of `docs/TRANSPORT-SECURITY.md` blocked the first build of issue 16.
- Options: (a) API keys only; (b) the learner signs in on a computer and moves the tokens to the phone; (c) "Continue with ChatGPT" on the phone, with a return address on `127.0.0.1` in the app.
- Decision and why: (c). The owner asked for a version without the Mac that uses the ChatGPT plan. OpenAI allows this for open-source apps and needs a return address on `127.0.0.1`. (a) stays the fallback. OpenAI's documents do not mention phones.
- Change: `modules/loopback-auth`, `src/lib/chatgpt-auth.ts`, `src/lib/openai-network.ts` (the only file that may go around the pinned transport).
- Validation: the unit tests and the native test on macOS. It works on the user's iPhone (issue 16, 2026-12-04).
- Impact and trade-offs: the app now has a second way to the network. It reaches only OpenAI's two hosts.
- Links: issue 16, `docs/TRANSPORT-SECURITY.md`.

## D-025 The phone runs the desktop's lesson engine, behind the same routes (2026-12-04) `accepted`

- Area: phone
- Problem: lessons with no computer need an engine on the phone. A second engine would drift away from the desktop's.
- Options: (a) write a small engine for the phone; (b) bundle the desktop's engine and replace its desktop-only files.
- Decision and why: (b). The prompts, the tools and the turn runner come from the fork at build time. The phone answers the desktop's routes itself, so the screens and the shared `SessionModel` do not change.
- Change: `scripts/solo-engine/build.cjs`, `src/solo/`, `useMode()` in `src/lib/flags-context.tsx`. In the monorepo (2026-12-21) the engine comes from `packages/server` and `packages/core`, never from `apps/desktop`, and the shared ChatGPT stream takes the phone's bridge (ADR 0002).
- Validation: `tests/solo/`, and a whole lesson in a Release build on the Simulator (issue 12).
- Impact and trade-offs: the bundle is larger. The engine loads only at the first request of a lesson on the phone. The phone's turn rules are a short copy of the fork's `src/server/chat-handler.ts`: read that file again after each upstream sync. A Node module that a sync adds to the engine makes the build fail.
- Links: issue 12, D-024.

## D-026 Each provider gets only its own address, from one file (2026-12-04) `accepted`

- Area: phone
- Problem: the phone settings let the learner connect other providers (issue 12 E). D-024 allows only two OpenAI addresses.
- How we found it: the approved mockup of 2026-12-04 has GitHub Copilot, Grok and API keys for 36 providers. The desktop's provider catalog has a fixed address for each model (35 of the 36 providers with an API key; TypeSafe has no model in the catalog).
- Options: (a) allow each HTTPS address; (b) keep one fixed list of addresses for all providers; (c) keep a fixed list for each provider, made from the desktop's catalog at build time.
- Decision and why: (c). With (a), a fault or a changed address could send a key to any server. With (b), it could send a key to another provider. With (c), a request names its provider, and the network file refuses an address that is not in that provider's list. A key is in the Keychain (this device only) and goes only to its own provider.
- Change: `src/lib/openai-network.ts` becomes `src/lib/provider-network.ts`. It stays the only file that may import `expo/fetch` and `expo-web-browser`. HTTPS only, no redirects, no cookies. The sign-in addresses (`auth.openai.com`, `auth.x.ai`, `github.com`, `api.github.com`) are in the same list by hand.
- Not on the phone: a custom address (the desktop's custom endpoint), because it can be any server.
- Validation: `tests/provider-network.test.ts` (no address of another provider, no redirect) and `tests/solo/provider-engine.test.ts` (the list is the same as the catalog).
- Impact and trade-offs: a new provider address needs an app update. Some providers are gateways (for example OpenRouter), so a lesson then goes through their servers.
- Links: D-024, issue 12 slice E, `docs/TRANSPORT-SECURITY.md`.

## D-027 Appearance belongs to the phone, and faint theme colors get stronger (2026-12-04) `accepted`

- Area: phone
- Problem: the phone gets the desktop's Appearance settings (issue 12 E4). They must work with a paired computer and without one, and the phone must not change the theme of the desktop.
- How we found it: the `UserSettings` record of the phone's store is for lessons on this phone, and it will sync (slice D). A measurement of the 13 desktop themes showed that 7 have text colors under WCAG AA (for example the quiet text of NvChad Onedark, 2.4:1).
- Options for the place: (a) the `UserSettings` record; (b) the desktop's settings, through the pairing; (c) a record of its own on this phone.
- Decision and why: (c), in the Keychain item `lh.appearance.v1`, like the feature flags. It is the only place that works in each mode and never syncs. The phone reads it before the first screen, so no other theme shows first. It has the desktop's field names, and the desktop's code checks it.
- Colors: each theme comes from the desktop's list (`src/core/themes.ts`). The phone mixes a color that is too faint with the text color of the theme, until it passes. A color that passes does not change. The OrbiTutor, OrbiTutor Light and Classic themes do not change.
- "Same as iPhone" is only on the phone: OrbiTutor in dark mode, and OrbiTutor Light in light mode. Another theme also sets the light or dark mode of the iOS parts of the app.
- Validation: `tests/palette.test.ts` (all themes) and `tests/app-appearance.test.tsx`.
- Impact and trade-offs: some themes look a little different from the desktop. A new phone starts with the standard look.
- Links: D-019, D-025, issue 12 slice E4.

## D-028 Nobody but the learner can read the learner's keys (2026-12-08) `accepted`

- Area: phone and desktop fork
- Problem: learners give OrbiTutor their API keys and sign-ins. The user's rule (2026-12-08): the makers of OrbiTutor must have no way to get them.
- How we found it: a check of where the keys go (2026-12-08).
- Decision: a key stays on the device of the learner and goes only to its own provider. OrbiTutor has no server that gets keys, no analytics and no crash reports.
- Facts checked on 2026-12-08:
  - Phone: the keys are in the Keychain (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, so not in iCloud and not on a new phone). Only `src/lib/provider-keys.ts` reads them, and only `src/solo/phone-lessons.ts` and `src/components/providers.tsx` use it. A key goes only to the addresses of its provider (D-026).
  - The phone gateway of the desktop has no route for the keys (`electron/phone-access.cjs`), so a paired phone cannot read the keys of the computer.
  - Sync (issue 10) has no key in its outbox. Keys never sync.
  - Neither app has an analytics or crash-report package.
- Rules for new work:
  - Sync (slice D) must never send a key, also not in a settings record or a log.
  - A research page (slice F) and a demo never get a key, a token or a cookie.
  - Never log a key or a provider error body that can hold one (the phone saves only the fixed texts of `packages/core/src/provider-error-text.ts`).
  - The desktop keeps the keys as plain text in `auth.json` (mode 600), as upstream does. Moving them to the macOS Keychain is a separate change (not planned yet).
- Correction (2026-12-27): the keys were not only in the Keychain. `expo/fetch` uses the shared URL cache of iOS. This cache saves a request with its `Authorization` header in `Library/Caches/com.orbitutor.app/Cache.db`, in clear text. A test on macOS over HTTPS showed it for a POST and a GET with the status 200, unless the reply had `Cache-Control: no-store`. The file stays on the phone, in the folder of the app. The native module `modules/app-guards` now corrects this at each app start, before the first request:
  - It sets the shared cache to a size of zero.
  - It deletes the old cache files, and checks that they are gone. If a file stays, the next start tries again.
  - It gives `expo/fetch` a session with no cache and no cookie storage.
- Validation: `tests/provider-network.test.ts` (no address of another provider), `npm run test:native-guards` (a key is in the cache file without the guard, and not with it). A test for sync comes with slice D.
- Scope (2026-12-21): the monorepo's ADR 0001 (`docs/adr/0001-who-can-read-learner-keys.md`) keeps this rule for the phone and the desktop. The web app has a different rule there: it stores keys encrypted on the server and tells users so.
- Links: D-024, D-026, issue 12, ADR 0001.

## D-029 The phone keeps its onboarding statuses in its own Keychain record (2026-12-22) `accepted`

- Area: phone
- Problem: the onboarding wizard (slice L8, `docs/practice/PLAN.md` 4.10) stores "done" or "skipped" for each page. At the first start the phone is not paired, so it cannot use the computer's `onboarding` settings section (ADR 0004).
- How we found it: the design of slice L8.
- Options:
  1. The phone's SQLite settings record (`src/store/settings-store.ts`). Each write there goes into the sync outbox, so two-way sync (slice D) would send the phone's statuses to the computer. The desktop would then see its own wizard as started, with the wrong pages.
  2. A new Keychain record on the phone, as the feature flags (`lh.flags.v1`) and the dictation choice (`lh.dictation.engine`).
- Decision: option 2. The record is `lh.onboarding.v1` (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`): `{ v: 1, pages: { <page>: "done" | "skipped" } }`. It never syncs. The rules come from `@orbitutor/core/onboarding` (`sanitizeOnboarding`, `onboardingDue`, `firstOpenPage`, `withPageStatus`). The record holds no secret; the Keychain is used because the app already reads it at start and it survives restarts.
- The pages: `welcome`, `phone` (pair with a computer: the same id as the desktop's "Pair your phone" page), `dictation`, `lesson`.
- When the wizard shows by itself: the record is empty and the phone is not set up (not paired, and no choice of where lessons run); or a started wizard has a page with no status. A phone that was paired before this build does not see it. A record that cannot be read shows no wizard. "Run setup again" in the header of Settings opens it at its first page, as on the desktop.
- Keys stay in the Keychain under ADR 0001 and D-028: the wizard's dictation page reuses the Dictation section of Settings and stores no key itself.
- Validation: `tests/onboarding.test.ts`, `tests/app-onboarding.test.tsx`, and the Simulator check on an iPhone SE and an iPhone Pro Max size.
- Links: ADR 0004, issue L8 in `docs/ISSUES.md`.

## D-030 Research reads web pages through its own native page reader, public HTTPS addresses only (2026-12-27) `accepted`

- Area: phone
- Problem: the research assistant (issue 12, slice F1) must read pages of any site. D-026 allows only the addresses of the providers. A page is untrusted: it can tell the assistant to open an address on the learner's home network.
- How we found it: the design of slice F1. The user approved the rule: a second fetch, only for research page reads. It uses HTTPS only, sends no key, no token and no cookie, stores no cookie, and refuses local names and IP addresses, also after each redirect. It has a size limit and a time limit.
- What we checked (Expo 58, `expo/ios/Expo/Fetch`): `expo/fetch` with `credentials: "omit"` sends no cookie, and with `redirect: "manual"` it does not follow a redirect. But it takes a name, and `URLSession` finds the address itself. So the app cannot see the address before the request. A public name can point to `192.168.1.1`, and a check of the name before the request does not help: the second lookup can give another address (DNS rebinding).
- Options:
  1. `expo/fetch` with a check of the name. It leaves the gap above.
  2. A reader service on the internet. Each address that research reads then goes to one more company.
  3. A small native module that finds the address, checks it, and connects to that exact address.
- Decision: option 3, `modules/page-reader`. One call reads one address and follows no redirect:
  - It takes only a host name, a path and a time limit. It makes the request itself: `GET`, port 443, no other header from JS. It gives back only the status, the content type, the `Location` header and the text. It drops `Set-Cookie`.
  - It finds all the addresses of the name one time. If one of them is not public, it refuses. It also refuses an address in the phone's own networks, because a device at home can have a public IPv6 address. If iOS does not give the list of these networks, it refuses each read. An IPv4 address inside the NAT64 prefix of the network gets the same check.
  - It connects to a checked address, with no second lookup. It asks iOS for no proxy (`preferNoProxies`), but iOS can still use one that a device profile requires. iOS checks the certificate for the name before the request leaves the phone.
  - The certificate check loads nothing from the network. Without this rule, iOS loads a missing issuer from an address in the certificate ("CA Issuers"), and a hostile page can use it to reach a device at home. The rule must come after `SecTrustSetPolicies`, because that call turns the load on again. A server that does not send its issuer is refused.
  - It reads at most 5 MB (the desktop's limit) and stops after 30 s.
- `src/lib/page-fetch.ts` checks each URL before each step: `https`, port 443, no user name or password, no IP address in any form, no local name (`localhost`, a name with no dot, `.local`, `.home.arpa` and the like). It follows at most 5 redirects, and each redirect gets all the checks again. One time limit of 30 s covers all the steps. The path and the query of the address that the assistant asks for have at most 500 characters.
- Not on the phone: the desktop's second try with `r.jina.ai` for a page that needs JavaScript (option 2), and PDF pages (slice F2 or later). Research gets a refusal and reads another page.
- The search keys use the rule of D-026: each search service has its own addresses in `provider-hosts.ts`, and a key goes only to its own service.
- Validation: `npm run test:native-page-reader` (address rules, a real TLS server, a wrong certificate, a missing issuer with a counter on its address, size, time, no cookie), `tests/page-fetch.test.ts` (names, redirects, limits), `tests/transport-security.test.ts` (the audited files).
- Impact and trade-offs: a new native build is necessary. On a network that allows the web only through a proxy, research cannot read pages. A page can still make research open another public HTTPS address, as on the desktop. The address can hold words of the research question, and the teacher can put words of the lesson in this question. So words of the lesson can leave the phone. The limit of 500 characters makes this smaller, but it does not stop it.
- Links: D-018, D-024, D-026, issue 12 slice F1, `docs/TRANSPORT-SECURITY.md`.

## D-031 The phone tests demos and draws figures in a hidden page with the lesson's own rules (2026-12-27) `accepted`

- Area: phone
- Problem: the desktop tests a demo and draws a figure for its assistant in a hidden browser. The phone has none.
- Options: (a) no test on the phone; (b) a hidden WebView with looser rules; (c) a hidden WebView with the page rules of D-018.
- Decision and why: (c). The assistant must see what the learner will see. A demo that needs a blocked file fails its test, so the assistant repairs it. No looser page exists in the app.
- How: `src/lib/hidden-pages.ts` and `src/components/hidden-page.tsx` show one page at a time, with `incognito`, the lock script and the CSP of the lesson. A figure has no script and no network: a page of our own draws the SVG as a picture and gives a PNG. A page that does not answer in time, or whose process stops, fails the test, and the assistant can try again.
- Correction (2026-12-27): the CSP alone does not keep a demo from other hosts. In the Simulator, a script `click()` on a `target="_blank"` link opened a TCP connection and sent the host name in the TLS start, with no tap. So a demo could send data in a host name.
- The native limit: `modules/app-guards` gives the data store of each WebView a proxy that does not exist, with no way around it. Only the three CDN hosts go around the proxy. WebKit then makes no TCP connection to another host. One change covers the hidden page and the lesson. The click guard in the lock script is the second layer.
- WebRTC (2026-12-28): the proxy has no effect on UDP, and a lock in the document of the demo does not cover a frame that the demo makes. In the Simulator, such a frame sent packets with no tap. Two layers now stop it, on each version of iOS. A test shows that each layer is sufficient alone:
  - `src/lib/demo-frame-lock.ts` removes WebRTC and WebTransport in each frame, before the first script of the frame.
  - A demo page loads only one frame, the frame of the demo. Each other page loads none.
- Known limits of the native limit:
  - It needs iOS 17. On iOS 16.4 to 16.7 the phone does not test a demo, and the demo assistant fails with "Demos need iOS 17 or later on this iPhone."
  - WebKit does not use a proxy for the phone's own addresses (for example `127.0.0.1`). A demo can still open a connection to the phone itself.
  - Name lookups (DNS): on macOS, a counter saw no lookup from a limited page, for a link, a request and an early connection. WebKit ignored `dns-prefetch` also with no limit. We did not measure this on an iPhone.
- Other ways that we tried in WebKit on macOS, with no connection: a worker, a `blob:` frame, a `javascript:` address, an `about:blank` frame and a video list.
- The size of a message from the page has a limit in the app: 200,000 characters for a demo and 11,000,000 for a figure. The result of a probe is a string of at most 2,000 characters. The word PASSED in a test result is a quality check. It is not a security check.
- The limits of an assistant (`WORK_LIMITS` in `src/solo/assistant-work.ts`). The desktop has none:
  - `quietMs`, 5 minutes: a run with no part of a reply and no step stops. `expo/fetch` has no time limit of its own.
  - `requests`, 60: the most model requests in one run.
  - `restarts`, 3: the most new starts of one job. The job record keeps the count (`restarts`) and the tokens of the earlier runs.
  - `nearMs`, 10 seconds: only a lost connection while the app is away, or at most this time before or after, starts the job again. Each other failure is a result.
- The learner can end a running assistant on its card. The rules are those of the desktop (`POST /api/activity/abort`): the lesson shows "aborted by the learner", and the teacher gets this fact in the running turn or in a new one.
- No turn starts by itself after Stop, or after a reply that ended with the app. The results wait for the next message of the learner.
- Impact: a demo test runs its CDN requests (D-018: three fixed hosts) with no tap from the learner.
- Validation: `tests/hidden-page.test.tsx`, `tests/solo/assistants.test.ts`, `tests/solo/assistant-limits.test.ts`, `tests/solo/app-solo.test.tsx`, `npm run test:native-guards` (a real WebView on macOS with counters for TCP, UDP and name lookups, and a control for each way that WebKit itself does not stop).
- Links: D-018, D-025, `docs/reviews/2026-11-23-artifact-sandbox.md`.

## D-032 The phone store keeps lesson families, a Trash and marks (2026-12-28) `accepted`

- Area: phone
- Problem: a sync needs to know where each part of a lesson came from, and a delete must not lose data.
- Options: (a) one JSON file for each family, as on the desktop; (b) columns and tables in the SQLite store of D-017.
- Decision and why: (b). One transaction saves a lesson, its Trash and its delete records, so a crash cannot divide them. The migration only adds columns and tables.
- Impact: an older version of the app cannot open the store. The phone makes a copy of the file before the change, and the next good start deletes it.
- Validation: `tests/store/migration-v2.test.ts` with a real version 1 database, `tests/store/family-store.test.ts`, `tests/store/graph-sync.test.ts`. Not measured on an iPhone.
- Links: ADR 0005, D-017.
