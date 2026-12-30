# Issues: LearnHarness Mobile

Parent: `docs/PRD.md`. Labels: `needs-triage` on all. Status: `todo`, `doing`, `done`.
Each issue is a vertical slice: it is done only when its tests pass and the upstream suite in the fork still passes (except the known upstream failure in `tests/subscription-auth.test.ts`).

Order: 01 → 01b → 02 → 03 → 04 → (05, 06, 07, 08 in any order; 19 after 05) → 09 → 10 → 11 → 12 → (13, 14) → 15.
17 (feature flags) is done. Later modes and features add their flag there.
16 (ChatGPT sign-in test on the iPhone) can run at any time after a development build runs on the user's iPhone. Its result decides the sign-in part of 12.

---

## 01 Fake provider + gateway against the real server `done`

Blocked by: none.

Build the deterministic test base and prove the gateway with the real upstream server.

- A fake OpenAI-compatible provider server (loopback) that replays scripted model responses (prober, teacher, practitioner, extractor). Configure it as a custom provider in a temporary `LH_DATA_DIR` (see upstream `docs/custom-providers.md`).
- Integration test: start the upstream server (`next start` or dev) with that data folder, put the gateway in front, pair, create a chat, `POST /api/chat`, read `/api/chats/:id/stream` through the gateway, reattach after a disconnect, read `/api/events`.
- Run the fork with `npm run desktop:dev`. Open "Phone Access…", turn it on, show the QR, pair with `curl`, remove the device. Fix what the real Electron window shows.

Acceptance: integration test passes; manual window check done; never touches the user's real data folder.

Result (fork commits `2657a55`, `78bb2bf`, `82fdb3e`): security fixes added (per-code pairing lockout; revoke closes open streams). CI job `phone-integration` added; it runs `npm run test:phone-integration`, which passes locally, also against upstream v0.6.1. Earlier result (`2657a55`): `npm run test:phone-integration` passes (8 tests). The window check found two bugs: the device list did not update after a pairing, and the spent QR code stayed on screen. Both are fixed and checked in the real window. The allowlist now matches the real routes. "Copy pairing text" (from 02) is done.

## 01b HTTPS with certificate pinning `done`

Blocked by: 01. User decision 2026-11-14: "Tailscale + LAN TLS now".

Why: the phone sends its token to saved LAN addresses before it knows that the server is the Mac (on another network, a device at the same IP gets the token), and LAN traffic is plain text.

- Gateway: HTTPS only, on every address. Self-signed certificate, made once, kept in userData, key file mode 0600. No plain HTTP listener.
- QR payload: add the SPKI SHA-256 pin of the certificate.
- Phone: store the pin with the connection; pin every request (pair, ping, API, SSE streams). Never send the token to a server that fails the pin. A 401 from a server that fails the pin does not delete the pairing.
- Phone: check URLs with `new URL()` (refuse user info, query, fragment, non-http(s)).
- Phone library: first check whether an Expo-compatible pinning library (for example react-native-ssl-public-key-pinning) also covers the SDK 58 global fetch (expo/fetch, streaming). If not, write a small local Expo module in Swift that does a pinned, streaming fetch behind the `remoteFetch` interface. Tell the user which option and why.
- Tests: gateway HTTPS and the pin in the QR payload; the phone refuses a wrong pin (unit test with an injected verifier); integration test with a wrong certificate; certificate rotation (a new certificate means pairing again).

Acceptance: all tests pass; no plain HTTP listener; the phone sends no token to a server with a wrong pin.

State (fork `8c1744d`, phone see PRD Status): all code and tests done.

- Certificate: own `node:crypto` code (user choice), P-256, no new dependency.
- Phone library: a local Swift Expo module (`modules/pinned-fetch`). The library option does not fit (TrustKit refuses self-signed certificates and hooks only React Native networking).
- Tests: fork 22 + 7 + 9 integration; phone 86 Jest; `npm run test:native-pin` checks the Swift pin check and URLSession on macOS against a real HTTPS server.
- Simulator check (2026-11-14, Xcode 26.6, iOS 26.5 SDK): the iOS build compiles `PinnedFetchModule.swift` with 0 errors. Pairing works over HTTPS with the pin: the app reached the Mac, got "connected", and the Mac listed the phone.
- Follow-up for the 02 screens (done 2026-11-14): the home screen shows a specific message for `wrongCertificate` (another device at the Mac's address, or a new certificate on the Mac). Tests: `tests/home-status.test.ts` and the pin test in `tests/app-pairing.test.tsx`.

## 02 Phone pairing `done`

Blocked by: 01, 01b.

- Unit tests for `src/lib/pairing.ts` (payload parse, first-answer-decides, unreachable fallthrough, 401 unpaired, remote fetch adds token and base URL). Test runner: Jest via `jest-expo` or node:test with tsx.
- Unit test: `src/shims/node-crypto.ts` gives the same SHA-256 hex as Node for the coverage fingerprint inputs.
- Connection store in the secure store (save, load, forget).
- Rewrite `src/app/_layout.tsx` (polyfills first, Stack) and `src/app/index.tsx`.
- Pairing screen: camera QR scan (`expo-camera`, `barcodeTypes: ["qr"]`) and a paste field.
- Desktop window: add "Copy pairing text" for the Simulator. (Done in 01.)
- `app.json`: camera permission text, `NSLocalNetworkUsageDescription`, ATS local networking. Development build (`npx expo run:ios`).
- Settings screen: connected Mac name, address in use, "Forget this Mac".

Acceptance: in the iOS Simulator, pair with the fork through the paste field; ping shows "connected"; removing the device on the Mac makes the phone ask to pair again.

State: done. Simulator check passed on 2026-11-14: the paste field paired with the fork (HTTPS with the pin), the home screen showed "Connected to MacBook-Pro-10.local.", and after "Remove" on the Mac the next ping showed "This phone was removed on the Mac. Pair again."

Found in the check and fixed:

- iOS changes typed straight quotes to curly quotes, also with `autoCorrect={false}`. The parser refused the text ("This is not a LearnHarness pairing code."). `parsePairingPayload` now changes curly double quotes back to straight quotes (test in `tests/pairing.test.ts`).
- The paste field placeholder showed `{"lh":1,...}`. It now shows `{"lh":2,...}`.

## 03 First teaching turn on the phone (mode 1) `done`

Blocked by: 02.

- Check that Metro bundles `components/session-core.ts` and the `src/core` barrel from the fork (watchFolders, `.ts` extension imports, `node:crypto` shim). Fix bundling problems in the phone project, not in shared code, where possible.
- Session list (`GET /api/chats`) with phase and pending marks. New session (`POST /api/chats`, then the first text input).
- Session screen: `SessionModel` with `remoteFetch`; transcript of text and reasoning parts while streaming.
- Question dock for probe (options, confidence stops, "I don't know", thinking field) and recall (text), with `questionDataForCall` + `buildAnswer` + `submitAnswer`.
- Maestro E2E with the fake provider: start a session, answer one probe, see the next turn.

Acceptance: E2E passes; one real lesson turn works with the Claude Code CLI on the Mac.

State (2026-11-14, commits `38b25db`, `41714af` and the follow-up commit): code and automatic tests are done. Two acceptance steps are open:

1. **Maestro E2E: passed (2026-11-14).** `e2e/first-turn.yaml` passed all 23 steps against the test Mac. Maestro 2.12.1 is in `~/.maestro` (official script; the Homebrew install built the whole openjdk chain from source on this Intel Mac and was stopped). It uses the installed Java 17. `npm run e2e:test` adds `~/.maestro/bin` to PATH. Two fixes from the run: `hideKeyboard` fails for a multiline field on iOS, so the flow taps static text (the screen uses `keyboardShouldPersistTaps="handled"`); the new-session prompt has the `testID` `new-session-prompt`, because its text is the same as the field's accessibility label.
2. **Real lesson turn: passed (2026-11-14).** The user paired the Simulator with the fork desktop app (dev shell, repo `data/` folder) and ran a lesson with the Claude Code CLI. The prober called `list_sessions` (it reads the knowledge graph first, as on the desktop), then the probe streamed into the dock, and the answered probes show on the desktop too. Findings, moved to later issues: raw error text on screen (fixed in `25a442c`, see issue 04), the refused-send retry bug (fixed in `25a442c`), plain look and raw Markdown (issues 05 and 18).

To run the E2E: `npm run e2e:mac` in the background (wait for "Test Mac ready"), then `LANG=en_US.UTF-8 npx expo start --clear --port 8081` in the background, then `npm run e2e:test`. Stop both servers after the run: the test Mac holds the fork's `.next/dev` lock. Each `e2e:mac` start makes a new one-use pairing code. The code expires after 5 minutes (`PAIRING_TTL_MS`), so run `npm run e2e:test` soon after "Test Mac ready".

The same steps passed by hand in the Simulator (2026-11-14) against the test Mac: pair, new session, the streamed probe, the answer (the Moon, 90%), the answered card ("Correct"), `probe_done`, and the teacher's wake turn without a reopen. This also proves streaming through the native pinned fetch on Hermes (`TextDecoder` and `ReadableStream` work).

What was built:

- Shared code: `src/lib/shared.ts` is the one place that imports from the fork (`@lh/*` alias in `tsconfig.json` and Jest). Metro bundles it with no change. Jest cannot load the fork's ES-only packages (typebox, d3-force, mdast, micromark), so `tests/setup/esm-to-cjs.cjs` bundles them once into CommonJS with the fork's esbuild (`tests/.cache`, not in git).
- `src/lib/mac-fetch.ts`: one stable fetch that uses the address in use, or the last address that worked (`useMacFetch()`).
- `src/lib/sessions.ts`: list, start (the opening text is kept in memory and sent once by the session screen, as on the desktop), read.
- `src/lib/use-session.ts`: the hooks over `SessionModel` (an external store for `useSyncExternalStore`; reattach on mount when a turn runs; `continueIfOwed`; stop on unmount).
- `src/lib/question-form.ts` and `src/components/question-dock.tsx`: probe and quiz (options, "I don't know", confidence stops, thinking), recall and explain (text), ask (options, Other).
- `src/lib/transcript.ts` and `src/components/transcript.tsx`: text, reasoning (closed by default), question cards with answer, grade and confidence, a short line for other tools. The question in the dock is not shown twice.
- Malformed questions: a question call that the shared check finds malformed shows "Ask again", which sends `retry-question` (as on the desktop).
- Events: `src/lib/events-channel.ts` reads `/api/events` through the Mac fetch (reconnect 1, 2, 5, 10 s; 60 s silence is a drop; 401 stops). `src/lib/session-events.ts`: `turn-started` attaches, `turn-settled` and `record-changed` read the record, a reconnect reads it again. Without this, the teacher's turn after the probe showed only after a reopen. The session list also reads again on these events.
- Screens: home (session list with phase and marks), `new-session`, `session/[id]`.
- Tests: Jest 159 (unit, screen tests with a fake Mac, a wake-turn test). `npm run test:integration` (4 tests) runs the phone code against the real fork server through the HTTPS gateway with the fake model, also in CI (job `integration`).
- `scripts/e2e-mac.ts` (`npm run e2e:mac`): a test Mac for the Simulator (temporary data folder, scripted lesson, gateway on 127.0.0.1). It writes the pairing text to `e2e/.pairing.txt` (not in git).

Notes:

- `next dev` compiles a route on its first request. A short fake turn can end before the phone attaches, so the integration test warms up the stream route first.
- After `probe_done`, the phase is "plan" until the first teaching question.
- Metro warns about two require cycles in the fork's `src/core` (upstream code; harmless).

## 04 Full teach cycle `done`

Blocked by: 03.

Desktop reference: `questionNeedsReveal`, `phaseAt3`, `derivePlanStatuses`, `answerForPresentation`, `dismissedAnswer` and `endsInFailedTurn` are in the fork's `src/core` barrel. `SessionModel` has `steer`, `dismissQuestion`, `stop`, `questionDraft` and `saveQuestionDraft`, and it retries a 409 by itself (polls every 500 ms for up to 30 s). The gateway allows `/api/chat`, `/api/chats/:id/steer`, `/api/chats/:id/dismiss` and `/api/activity/abort`. Compaction has no client route: the Mac starts it, and the phone reads `compacting` from the record and the `compaction-changed` event.

Each slice lists its error states (`AGENTS.md`, "Error states"). Every error on screen goes through `describeError`.

**0. Error states and no raw text: done (2026-11-14, `25a442c`).** `src/lib/user-error.ts` (`UserMessage`, `userMessage`, `UserFacingError`, `describeError`), `ErrorText` takes only a `UserMessage`, ESLint blocks the ways around it, and the rule is in `AGENTS.md`. A text that the Mac refuses before it saves it goes back to the composer, and Try again sends it again; `retry` only for a saved turn that failed. Screen tests: refused opening text, failed saved turn, gateway 403.

**A. Check questions, explain and ask: done (2026-11-14, `d5d4581`).** `src/lib/reveal.ts` (`revealPlan`, `followsQuestion`), `RevealBar` and drafts in `src/components/question-dock.tsx`, `readingThinking` in `answerFor`. The hook (`use-session.ts`) keeps the last unsent input (text or answer), and Try again sends it again; the waiting question stays open when the status is `error`. Drafts live in `SessionModel` (they survive a dock remount, not a screen reopen). Explain and ask already worked from issue 03.

- A teach-phase check (`questionNeedsReveal`) arrives closed: "Check your understanding", a short preview, and Open. While it is closed, the reading-thinking field ("Whatever comes to mind as you read.") shows under the teaching text. It opens by itself when it follows another question (desktop `revealArrival`). A `predict` question arrives open.
- The answer carries `readingThinking` when it is not empty. Explain answers (text) and ask questions (single, multi, Other, text) use the same dock.
- Drafts: the form and the reading thinking survive a dock remount while the screen is open (`saveQuestionDraft`).
- Error states: an answer that the Mac refuses or that fails keeps the form and the reading thinking, and shows the mapped message; submit is off while the session compacts ("The Mac is making the history shorter…").

**B. Lesson map, phase and answered cards: done (2026-11-14).**

- Phase in the header under the title: Probing, Planning, Teaching (`phaseAt3Lh`, the desktop `PhaseChip` labels). Dividers (`src/lib/transcript.ts`): "Plan · N steps" at the probe-handoff marker (the step count of the first plan after it, else "Planning"), "Teaching" where the first tagged check is called (`phaseTimeline`, `teachStepIndex`).
- Lesson map: `src/lib/plan.ts` (`latestPlanTree`, `planSteps`: a stable prerequisite order, the indent is the longest prerequisite chain, statuses from `derivePlanStatusesLh`, "visited" shows as done). "Plan" in the session header and the plan row in the transcript open `src/components/plan-sheet.tsx` (a page sheet with Now, Done, Next).
- Answered cards: `src/lib/answer-card.ts` (`presentAnswer` with `answerForPresentation`). The card shows the kind label, correct, incorrect or didn't know, ✓ and ✗, the confidence, "Your thinking" and "Why" (tap to open), the reading thinking above the card, and "The answer" for explain. A skipped question shows "You skipped this question."
- Error states and their tests: a failed plan call (`output-error`, or `ok: false`) shows a failed tool row and no map; a plan with no nodes, bad nodes or no tree gives no map; a later failed plan keeps the earlier map; a check for a step that is not in the plan moves nothing; a cycle in the tree lists each step once; a malformed answer record shows "Answered. The phone cannot show this answer." and never raw data; bad fields in a record are left out. Tests: `tests/plan.test.ts`, `tests/transcript.test.ts`, `tests/app-session.test.tsx` (slice B).

**C. Steer, stop, retry, foreground: done (2026-11-14).** Code: `src/lib/use-session.ts`, `src/lib/session-events.ts` (`syncSession`, hooks `onSnapshot`, `onSyncError`, `onCompaction`), `src/app/session/[id].tsx`, `src/components/question-dock.tsx`.

- While a turn runs, the composer sends a steer (`SessionModel.steer`); "Waiting for the teacher: …" shows until the steer is in the record (`visibleQueuedSteers`). The send resolves when the Mac accepts the text, so the composer is free during the turn.
- Stop in the header while a turn runs (confirm "Stop this turn? The partial answer stays."), then `stop()` and `POST /api/activity/abort` `{kind:"turn", id}`, then a record read. Skip was here first; the acceptance check removed it (see below).
- Try again shows only for an unsent input or when `endsInFailedTurn` is true, and it waits while the Mac compacts. A failure that cannot be retried shows Close only, as on the desktop.
- Background: the phone stops reading the stream; the turn runs on. Foreground: the events channel connects again and the sync attaches again.
- Error states and their tests (`tests/app-session-controls.test.tsx`, `tests/user-error.test.ts`, `tests/session-events.test.ts`): a refused steer puts its text back with the mapped message; a steer that gets 409 while the phone still settles the turn keeps its text in the composer (SessionModel sends it as a message only when idle); an abort with 409 `not_running` is not an error; a failed abort shows "The phone could not stop the turn. It still runs on the Mac." and attaches again; a record read that fails after the foreground shows "The phone could not read this session from the Mac. Try again." with Try again; no Try again when nothing can be retried.

**D. Compaction state and error banner: done (2026-11-14).**

- `compacting` from the record (`readSession`, each sync) and from `compaction-changed`: "The Mac is making the history shorter…"; Send, Send answer and Try again wait. Reading and Stop still work. The transcript shows "Context compacted" and "History compacted · N K tokens".
- One banner for the session: the mapped text, Try again when an action applies, Close.
- Error states and their tests (`tests/app-session-compaction.test.tsx`, `tests/transcript.test.ts`): a missed `compaction-changed` is fixed by the next record read; a compaction that never ends does not lock the screen (the phone reads the record every 30 s); a compaction part with bad data shows the divider without a count.
- Test setup note: `renderRouter` turns on Jest's fake timers. `package.json` keeps `nextTick` and `queueMicrotask` real (`fakeTimers.doNotFake`): the web streams use them, and a new fake clock in the next test lost them, which stopped the streams of later tests. The shared fake Mac is `tests/helpers/fake-mac.ts`.

**E. Tests: done (2026-11-14).** Jest for each slice and each error state (261 pass). `npm run test:integration` passes (4 tests). Maestro on the Simulator (both passed 2026-11-14):

- `e2e/teach-cycle.yaml` (`npm run e2e:teach`): the Mac has no model set, the first text gets the clear refusal (no raw code), the model is set on the Mac, Try again sends the same text, then probe → plan (Planning, "Plan · 2 steps", the Plan sheet with Next) → "Ready." → teach (Teaching, the check behind "Check your understanding", the reading thinking) → the answered card (CHECK, CORRECT, the reading thinking) and the Plan sheet with Now.
- `e2e/first-turn.yaml` (`npm run e2e:test`): the issue 03 flow, with the new card text.
- `scripts/e2e-mac.ts` now scripts the plan and teach turns and has a control server on 127.0.0.1 (`POST /models/clear`, `POST /models/set`; URL in `e2e/.control.txt`, not in git). `scripts/e2e-test.sh` runs one flow. Each flow needs a new `npm run e2e:mac` (the scripted lesson and the one-use pairing code are for one run).
- A bug that the run found: the keyboard covered the message field. The session screen now uses `KeyboardAvoidingView` (`behavior="padding"`, `useHeaderHeight()` from `expo-router/react-navigation`, as the Expo keyboard guide says), the composer and the queued steers stay under the transcript, and the transcript scrolls to the end when the keyboard opens.

**Acceptance check: done (2026-11-14, fix `1f2f104`).** The user ran one real lesson on the Simulator, paired with the fork desktop app (dev server and Electron with a temporary `LH_DATA_DIR` and `LH_AUTH_FILE`), with the Claude Code CLI (`sonnet`): probe (4 questions), `probe_done`, plan (`plan_init`), teach (a prediction, then a check behind "Check your understanding"). All phases worked. The check found 3 problems, fixed in one change:

1. **Literal `\n` text.** The Claude Code CLI sent some tool arguments with the two characters `\` and `n` in place of line breaks, also in code fences. The Mac stores the text as it came. The desktop repairs it before display (`repairMathForDisplay`, `src/core/math-delims.ts`); the phone did not. Now `src/lib/teacher-text.ts` (`teacherText`) calls the same shared function for the teacher's text, the reasoning, the questions (dock, preview, transcript, answered card), the options, Why and "The answer". The learner's own text stays as typed, and the answer record keeps the original question text. The function repairs `\n` only in clear text layout (code fences, a blank line between paragraphs); a single `\n` stays, because it can be a math command such as `\nabla`. Tests: `tests/transcript.test.ts` ("literal \n text"), `tests/app-session.test.tsx` (prediction with literal `\n`).
2. **No kind label on the open question.** The dock now starts with the desktop's label (`dockLabel`, from `cardLabel`): PROBE, RECALL, PREDICTION, CHECK, EXPLAIN or QUESTION, and " · SELECT ALL THAT APPLY" for multi-select. Tests: PROBE, CHECK and PREDICTION in the screen tests.
3. **Skip removed (user decision).** "I don't know" gives the teacher an honest answer, and the desktop has no skip button (it dismisses a question only through the stop action, `components/chat.tsx`). Removed: both Skip buttons, the confirm, `skipQuestion` in `use-session.ts`, and the "could not skip" text in `describeError`. A question that the desktop dismissed still shows "You skipped this question." Tests: no Skip on the open probe and on the closed check; a dismissed record still shows skipped; the old dismissal text is no longer mapped.

Not a bug: each quiz starts at 50% confidence; the desktop slider also starts at 50%.

Found for later: rich rendering (issue 05: Markdown, code blocks, the probe assessment card, the plan graph), dictation (issue 07), the app icon and splash screen (issue 18).

Acceptance: the Maestro E2E passes; each error state above has a Jest test; the user checks one real teach cycle on the Simulator. All three are done.

## 05 Rich rendering `done`

Blocked by: 03.

- Markdown, KaTeX math, code, Mermaid.
- Found in the issue 04 acceptance check (user screenshots of the desktop are the reference):
  - Teacher text shows raw Markdown on the phone: `## Step 1`, `**bold**`, `*italic*`, `- ` lists and backticks.
  - Code fences need a code block as on the desktop: a dark block with line numbers and syntax colors. Inline code (`true`, `count`) in small mono boxes, also in question options.
  - The `probe_done` call shows as a plain "Tool: probe_done" line. The desktop shows a "Probe concluded: your assessment" card with one block for each strand.
  - The lesson plan: the desktop draws the plan as a graph with arrows (prerequisites). The phone has only the list in the Plan sheet.
- Visual (SVG) and demo artifacts moved to issue 19 (user decision 2026-11-14).
- User feedback 2026-11-16 (real iPhone): code blocks, Mermaid charts, graphs and tables often need a sideways scroll. The user wants them to fit the screen width, shrunk if necessary, with a way to zoom into a part. Mockups first (options for fit and for zoom), then build.
- Wide-content decisions (user, 2026-11-16, from mockups at the SE width; A for all four):
  1. Code: wrap long lines at the normal text size. A wrapped line continues under itself; the line number shows only on its first part. No sideways scroll.
  2. Tables: fit the width. The text shrinks a little (to 13 pt at the smallest), then the words in each cell wrap. Not cards.
  3. Mermaid charts and plan graphs: always fit the width, with no minimum text size. Zoom gives the detail.
  4. Zoom: a corner button (expand icon) on each wide block opens a full-screen viewer: pinch, drag, double-tap to zoom in or back to fit, sharp text at each zoom, landscape allowed. Code opens in the viewer with no wrap. Not a tap or a long press on the block (a tap on the Plan block opens the Plan sheet; a long press copies).

**How the desktop renders (read 2026-11-14).**

- Markdown: `Streamdown` in `components/ai-elements/message.tsx` (GFM, `remark-breaks` in the cjk plugin's `remarkPluginsAfter`, dollar math with `singleDollarTextMath`). Remote images are blocked ("[Image blocked: alt]"). `transformMathDelimiters` reads the old `\(…\)` and `\[…\]` math. Tool text goes through `repairMathForDisplay` (`ToolContentResponse`).
- `components/md-blocks.tsx`: code fences use Streamdown's `CodeBlock` (Shiki `codeToTokens`, JavaScript regex engine, themes `github-light` and `github-dark`, line numbers unless the fence meta has `noLineNumbers`, `startLine=N`). Inline code: mono, `--lh-ink-code`. A copy icon on each block. GitHub alert markers (`[!IMPORTANT]` and 4 more) make a callout box.
- Math: KaTeX 0.18. Mermaid: `components/mermaid-render.ts` (`securityLevel: "strict"`, a theme for each mode, font size 16), a spinner while the fence is open, `MermaidError` with Try again.
- `probe_done`: `components/artifacts/probe-done-card.tsx`. The input goes through `parseProbeDoneInput` (shared core). A folded card "Probe assessment · N strands" that opens to one block for each strand and the summary.
- Plan graph: `components/plan-block.tsx`. The layout is dagre (`dagre-d3-es`) with no DOM (`blockLayout`, `edgePathD`, `wrapTitle`, `nodeWidth`). The SVG is drawn by hand. The transcript block has one color (no statuses); the popup shows statuses and has pan and zoom. The file also imports `lucide-react` and DOM components, so the phone cannot import it as it is.

**Decisions (user, 2026-11-14).** The user saw mockups of each option and chose A for all 4.

1. Native hybrid renderer. Markdown, code, inline code, the probe card and the plan graph are native views. Not a WebView for each message (rejected: a separate web bundle of the fork's components, a height sync for each message, more memory, Jest cannot see inside it).
2. Math in a KaTeX WebView island: one island for each paragraph or block that has math. The same engine as the desktop. Mermaid uses the same island. Not MathJax SVG (rejected: a different engine from the desktop).
3. Visual and demo artifacts are a separate issue (19).
4. Copy is in this issue: a long press on a block copies its source (code as text, a table as Markdown, math as TeX, Mermaid as the chart source). Uses `expo-clipboard`.

Accepted limit: inline code in native text gets only a color and a background (no padding, no rounded corners, from memory, check in slice A). Issue 18 decides the final look.

**Slices.**

- **0. Fork: shared plan layout. Done (2026-11-14, fork `c6e79ca`).** The pure layout is in the fork's `components/plan-layout.ts` (dagre placement, `edgePathD`, `wrapTitle`, the geometry constants and the arrowhead). `plan-block.tsx` imports it and re-exports every name, so the desktop does not change. Fork: lint and typecheck clean, the plan tests pass (58), `npm test` has only the 3 known upstream failures. Phone: `src/lib/shared.ts` exports the layout, Jest converts `dagre-d3-es` and `d3-shape` to CommonJS (`tests/setup/esm-to-cjs.cjs`), `tests/plan-layout.test.ts` (6: placement, a dangling edge, a cycle, an empty plan, a path, a long title). `npx expo export --platform ios` bundles it into Hermes bytecode.
- **A. Markdown. Done (2026-11-14).** `src/lib/markdown.ts` (`parseMarkdown`: `transformMathDelimiters`, then `remend` with `htmlTags: false`, then `mdast-util-from-markdown` with GFM and dollar math, as Streamdown on the desktop; `safeLinkUrl`, `alertContent`, `markdownPreview`). `src/components/markdown.tsx` (`Markdown`) draws the tree as native views, with an error boundary for each message. The parser packages come from the fork's `node_modules` (`tsconfig.json` paths, Metro `nodeModulesPaths`, Jest `esm-to-cjs`), so the versions are the same as the desktop's. Used for the teacher text, the reasoning, the dock question, context and options, the closed check preview (one plain line), the answered card (question, options, Why, "The answer") and the open question card. The learner's own text stays plain, as on the desktop. Code fences show as a plain mono block with line numbers (colors in slice B). Math shows as its TeX source (KaTeX in slice C). Tests: `tests/markdown.test.tsx` (24, also every teacher text in the fork's golden fixtures). Not checked yet on the Simulator.
- **B. Code blocks. Done (2026-11-15).** The Hermes check: a macOS build of the app's own Hermes VM (`ios/Pods/hermes-engine/destroot/Library/Frameworks/macosx/hermesvm.framework`, 260318099.0.5) runs Shiki 3.23.0 through a small C++ host. Hermes's `String.prototype.matchAll` drops `groups`, so 6,225 of 167,608 grammar regexes failed and 45 of 235 languages lost colors. The fix is `src/shims/match-all.ts` (`fixMatchAll`, on top of `exec`, only when the bug is there; called in `src/shims/polyfills.ts`). After the fix, 227 of 235 languages give the same tokens as Node. Hermes has no `v` RegExp flag, so 89 regexes (mostly Haskell and Stata) are skipped, and C++, PHP, Haskell and MATLAB color a few tokens differently. User decision 2026-11-15: use the shim and Shiki. `src/lib/code-highlight.ts`: `createHighlighterCoreSync` with the JavaScript engine (`forgiving: true`) and `github-light` / `github-dark`; 42 bundled languages with their fence aliases, each grammar loads on first use (`require`); a cache of 64 blocks; plain above 12,000 characters or 300 lines, lines over 1,000 characters plain, 2 s time limit for one line (the first line also compiles the regexes). `parseMarkdown` marks a fence that is not closed yet (`data.open`); it stays plain until it closes. The block takes the theme's background and the mode's colors (`useColorScheme`). Tests: `tests/match-all.test.ts` (4), `tests/code-highlight.test.ts` (7), `tests/markdown.test.tsx` (5 new: colors, dark mode, open fence, unknown language, failure and size). `npx expo export --platform ios` bundles it (9.5 MB Hermes bytecode). Copy: a long press on a code block, a table or a math block copies its source (`CopyBlock` in `src/components/markdown.tsx`; `tableMarkdown` in `src/lib/copy-source.ts` writes GFM with the alignment row, an image becomes its alt text, and only safe links keep their URL). A label shows "Copied" or "Could not copy." for 1.5 s. VoiceOver gets a "Copy" action. Tests: 5 more in `tests/markdown.test.tsx` (code, table and math, VoiceOver, error state 17). The dev build of 2026-11-15 has `expo-clipboard`, `react-native-svg` and `react-native-webview` (user decision: one build for slices B to E; `npx expo run:ios --no-bundler` built with 0 errors). **Simulator check passed (2026-11-15)** with the scripted Mac (`LH_E2E_RICH=1 npm run e2e:mac`, then `npm run e2e:teach`): headings, bold, italic, lists, inline code, a link, the table and the math source draw (slice A); TypeScript and Python in the Shiki colors on the real Hermes, `startLine=10`, the unknown language plain; dark mode uses `github-dark`; sideways and vertical scroll work; a long press copies the code and the table (checked with `xcrun simctl pbpaste`: the table has the alignment row and "moon" for the image, no URL) and shows "Copied". Found and fixed in the check: a `Pressable` around a block stopped the block's sideways scroll on iOS. The press target now sits inside the scroll view (`CopyTarget`), with a regression test. Seen in the check, for issue 18: a narrow table column wraps "[Image blocked: moon]" letter by letter.
- **C. Math and Mermaid islands.** `react-native-webview` with a local HTML page that has KaTeX and Mermaid in it (no network). The text goes in as escaped data. The island reports its height.
  - Facts (2026-11-15): the fork has KaTeX 0.18.2 and Mermaid 11.17.0 (`@streamdown/mermaid` uses the top-level copy). The desktop uses `rehype-katex` with `throwOnError: false`. `katex.min.js` is 268 KB, the CSS is 28 KB, the woff2 fonts are 296 KB, and `mermaid.min.js` is 3.4 MB. The react-native-webview 14.0.1 Guide says that local HTML files do not load reliably (#428, #518). `source={{ html }}` needs `originWhitelist={["*"]}`. `injectedJavaScriptObject` sends JSON into the page. On iOS, `onContentProcessDidTerminate` fires when the process stops. The library has no auto height. The docs say nothing about a CSP `<meta>` tag, so check it on the Simulator.
  - Decisions (user, 2026-11-15):
    1. KaTeX runs in Hermes (`katex.renderToString`). The island gets the finished HTML with the KaTeX CSS and fonts. Jest sees math errors (state 8) before a WebView starts. Check KaTeX on the real Hermes VM first, as in slice B.
    2. Two pages: a math page (CSS and fonts as `data:` URIs) and a Mermaid page (`mermaid.min.js`). A script builds both from the fork's files into a JS module. They load with `source={{ html }}`.
    3. An island starts its WebView only when it comes near the visible part of the transcript. Before that, it shows its source as a placeholder. It keeps its measured height.
    4. A paragraph with inline math goes into one island with all its text (bold, inline code, links as escaped HTML). A link tap goes back to the app and opens through `safeLinkUrl`.
  - Plan: CSP `default-src 'none'` with inline scripts and styles and `data:` fonts and images only; `onShouldStartLoadWithRequest` refuses every load after the first; no new windows, no data detectors, no link preview, `incognito`, no cache. Model text goes in only through `injectedJavaScriptObject`. A `ResizeObserver` sends the height; the app accepts only a finite number in a range, and after 3 s with no valid height it uses a minimum height and the content scrolls inside. Mermaid has a 10 s time-out. A stopped process loads again one time, then the fallback shows. A mode change sends new colors and the Mermaid theme.
  - **Done (2026-11-15). Simulator check passed** with the scripted Mac (`LH_E2E_RICH=1 npm run e2e:mac`, then `npm run e2e:teach`; the rich text now also has inline math with a link, a formula that KaTeX cannot draw, a good Mermaid chart and a broken one).
    - Hermes check: `scripts/hermes-run/run.sh <entry>` (`npm run hermes:run`) bundles a file with the fork's esbuild and runs it on the app's own Hermes VM (`scripts/hermes-run/host.cpp`). KaTeX 0.18.2 gave byte-identical output on Hermes and Node for 140 renders (70 formulas, inline and display, 24 errors on both). One render takes about 0.7 ms on Hermes.
    - Pages: `scripts/island-pages/build.cjs` builds `.cache/island-pages/islands.js` (not in git) from the fork's files. Metro (`metro.config.js`, module name `lh-island-pages`) and Jest (`tests/setup/esm-to-cjs.cjs`, `moduleNameMapper`) call it; it builds again only when an input is newer. The HTML has no script: the CSP is `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'`. The page script (`common.js` with `math-runtime.js` or `mermaid-runtime.js`) and `mermaid.min.js` go in through `injectedJavaScript`, which WebKit runs outside the page CSP (checked on the Simulator). The data goes in through `injectedJavaScriptBeforeContentLoaded` as a JSON literal (`islandDataScript`: `window.__lhIslandData = {…}`, with `<`, `>`, `&`, U+2028 and U+2029 as `\uXXXX`). The Mermaid script is written ASCII-only (`\uXXXX`), because Hermes keeps a string with one non-ASCII character as UTF-16: the iOS bundle is 14 MB (9.5 MB before slice C; 17 MB without the escape).
    - App side: `src/lib/math-html.ts` (`renderTex` with `throwOnError`, `trust: false`, `strict: "ignore"`; `paragraphIsland`, `mathBlockIsland`; links get `data-link` indexes and no `href`), `src/lib/island-messages.ts` (`parseIslandMessage`), `src/components/web-island.tsx` (lockdown, height, reload), `src/components/islands.tsx` (`MathIsland`, `MermaidIsland`), `src/components/island-viewport.tsx` (near the screen; the session screen gives the viewport), `src/components/copy.tsx` (copy helpers moved out of `markdown.tsx`), `src/lib/open-link.ts`. A live math island gets new text with `postMessage` while a reply streams, so it does not load again for each word. A heading or a table cell with math still shows the TeX source in mono.
    - Tests: `tests/math-html.test.ts` (11), `tests/island-messages.test.ts` (3), `tests/island-pages.test.ts` (4), `tests/island-runtime.test.ts` (8, the page scripts in a `jsdom` window), `tests/islands.test.tsx` (27, error states 8 to 12 and 16 with the WebView mock in `__mocks__/react-native-webview.tsx`). Jest: 372 pass.
    - Seen on the Simulator: the display formula and the inline math paragraph draw with KaTeX; the broken formula shows its source in mono with "The phone cannot show this formula."; the good chart draws; the broken chart shows "The phone cannot draw this diagram.", Show the source and Try again; a long press on the formula copies the TeX (`xcrun simctl pbpaste`); a hold and drag that starts on the chart copies nothing; a tap on the link in the math paragraph opens it; dark mode draws the formula in light text and the chart in Mermaid's dark theme.
    - Found and fixed in the check:
      1. react-native-webview 14.0.1 on iOS puts the JSON of `injectedJavaScriptObject` inside a JavaScript template literal with no escaping. A backslash or a newline broke the JSON (every island said "data"), and a backtick or `${` in model text would run as code in the page. The island no longer uses that prop (regression tests in `tests/islands.test.tsx`).
      2. The session screen scrolled to the end on each content size change. An island that starts near the screen changes its height, so a reader who scrolled up was pulled back to the end. It now follows new content only when the reader is at the end (`isAtEnd`, 80 pt).
      3. The long press: React Native sees no touches over a WebView (a `Pressable` around it never fired), and when the transcript takes over a drag, WebKit can send the page no `touchcancel`, so a 500 ms timer in the page copied during a scroll. The page now sends `longpress` on `touchend` after a still hold of 500 ms or more.
    - Simulator tool: the first screenshot after a swipe can be an old frame. Take a second screenshot before you tap by coordinate.
- **D. Probe card.** Native, with `parseProbeDoneInput`. Each strand uses the slice A renderer.
  - Decisions (user, 2026-11-15, from mockups):
    1. Layout A, as on the desktop: a folded card "PROBE ASSESSMENT · N strands". A tap on the header opens one block for each strand (the name, then the assessment) and the summary last. The open state is local to the card (not kept).
    2. The notes use the word "prober", as on the desktop.
    3. A long press on the card header copies the assessment as Markdown: each strand as a bold name and its text, then the summary. The same "Copied" label as the other blocks. Never the raw tool record.
  - Fact: the schema has `minItems: 1` for `strands`, so an empty list does not parse. The server refuses such a call (`output-error`).
  - **Done (2026-11-15). Simulator check passed** with the scripted Mac (`LH_E2E_RICH=1 npm run e2e:mac`, then `npm run e2e:teach`; the prober now sends a `probe_done` that the Mac refuses, then a rich assessment with 3 strands: bold, italic, inline code, a literal `\n\n`, inline math and a summary).
    - Code: `src/lib/probe-card.ts` (`probeCardData` reads the part in the desktop's order with the shared `parseProbeDoneInput`, now exported in `src/lib/shared.ts`; `PROBE_NOTE`; `probeMarkdown` for copy), `src/components/probe-card.tsx` (`ProbeCard`), a `probe` row in `src/lib/transcript.ts`. The strand text goes through `teacherText`, then the slice A `Markdown` (math islands work inside a strand).
    - Tests: `tests/probe-card.test.tsx` (20: the rows from native records, error state 13 with all 4 notes, the fold, Markdown in the strands, copy, VoiceOver, copy failure, a strand whose renderer throws).
    - Seen on the Simulator: the malformed note, the folded card "3 strands ▸", the open card with all strand formats and the KaTeX island, the summary last, dark mode, a long press copies the Markdown (`xcrun simctl pbpaste`) and leaves the card open or folded.
    - Found and fixed in the check:
      1. A strand name with its own bold gave broken Markdown in the copy (`**The Moon's **gravity****`). `probeMarkdown` now removes `**` and `__` inside the name.
      2. The transcript stopped following new content at the end (the Maestro step "Check your understanding" failed; the check card stayed under the screen). The app's own animated `scrollToEnd` sends scroll events, and a middle frame after an island grew was not at the end. Now only the reader's own scroll changes the decision: a drag, its momentum, or a tap on the status bar (`createEndFollow` in `src/components/island-viewport.tsx`, a test in `tests/islands.test.tsx`). After the fix, `npm run e2e:teach` passes from start to end.
      3. Second round (user check, 2026-11-15): on iOS the app's own animated scroll also sends `onMomentumScrollEnd`, so the follow stopped again. Now only a drag starts a reader scroll (`dragStart`), and the momentum after it ends it; a drag with no speed ends it at once.
      4. Table columns (user check): the width was a guess from the character count, and a blocked image counted as 0 characters, so "[Image blocked: moon]" wrapped letter by letter. A hidden layer now measures each cell on one line (`onLayout`); each column is as wide as its widest cell, up to 240 pt, then words wrap. The guess (now with the shown image label, `shownText`) is used only until the measure comes.
      5. Centering (user check): the Mermaid chart sat at the left edge of its island (`#root svg` now has `margin: 0 auto`), and a narrow table sat at the left (its sideways scroll now centers the content; a wide table still scrolls from the left edge).
    - Spacing scale (user request and decision, 2026-11-15, from mockups): option A, a 4-point grid, spacing only (font sizes and corner radii stay until issue 18). `src/components/spacing.ts` (`SPACE`: xs 4, sm 8, md 12, lg 16, xl 24, xxl 32). Every padding, margin and gap in `src/` now uses a `SPACE` name (12 files; old values mapped to the nearest step: 2–4 → xs, 6–8 → sm, 10–14 → md, 16 → lg, 32 → xxl). Sizes such as `minHeight` stay. ESLint `SPACING_RULES` (`eslint.config.js`) blocks a number in a padding, margin or gap (0 is allowed). Points, not percentages: iOS points already match each screen's density, and text does not grow with the width. Format, lint, typecheck and Jest (395) pass. **Simulator check passed (2026-11-15)** on an iPhone SE (3rd generation, 375 x 667 pt, iOS 26.5) and the iPhone 17 Pro Max (440 pt, iOS 26.3): `npm run e2e:teach` passes on both; the pairing screen, the home screen, the session screen (rich blocks, the probe card open, the answered card), the Plan sheet and Settings fit with no overlap. Wide tables and long code lines scroll inside their block (error state 15).
      - Found and fixed in the check: (1) on the SE the six confidence stops wrapped ("100%" on a second line); they are now one row of equal stops, and the text shrinks to fit with a large text size. (2) The dev build's warning toast covered "Send answer" on the SE (see the PRD facts); the fork's require cycles and one React Native warning no longer show it.
- **E. Plan graph.** `react-native-svg` with the shared layout from slice 0. The transcript gets the one-color block, the Plan sheet gets the graph with statuses. The list stays in the Plan sheet.
  - Decisions (user, 2026-11-15, from mockups; A for the first three, B for the fourth):
    1. The transcript block is the one-color graph at full width, as on the desktop (no statuses). A tap opens the Plan sheet.
    2. The Plan sheet shows the graph on top and the list under it, in one scroll.
    3. The sheet graph uses the desktop status colors: done in the strong line ink, the current step with a faint yellow glow, upcoming in gray (also the arrows that touch an upcoming step). The list keeps its colors until issue 18.
    4. A wide plan shrinks to fit the width down to a minimum text size, then scrolls sideways. In the Plan sheet the graph also has pinch zoom and drag (as the desktop popup).
       - **Replaced for the Plan sheet (owner's phone check, 2026-12-22).** The minimum text size cut a wide plan at the right edge and a tall plan at the bottom. The sheet now opens with the whole graph in its frame (`sheetGraphFit`: the frame width, at most 60% of the screen height and never under 400 pt), with no minimum text size. The pinch goes up to 4, or more when the reading text size needs it. A double-tap zooms in (at least to 11 pt text), and the next one goes back to the fit. `graphScale` and `MIN_SCALE` are removed.
  - **Done (2026-11-15). Simulator check passed** on the iPhone 17 Pro Max and the iPhone SE (3rd generation): `npm run e2e:teach` passes on both, the transcript block, the Plan sheet graph, pinch zoom, drag and dark mode were checked by hand.
    - `src/lib/plan-graph.ts` (pure): `planGraph(tree, pad)` runs the shared `blockLayout`, `wrapTitle` and `edgePathD` and gives boxes, text lines and edge paths, or null when the layout throws. A repeated step id keeps its first title; self and repeated edges are dropped. `graphScale` (removed 2026-12-22, see decision 4): the node text is 11 units; the scale was at most `TEXT_CAP_SCALE` (as the desktop) and at least 10 pt text (`MIN_SCALE`). The pinch and drag math has the desktop popup rules (`components/pan-zoom.ts`: the fit is the floor, a drag stops at the edges, a pinch keeps the point under the fingers, zoom up to 4) as a viewBox window: `fitViewport`, `pinchViewport`, `panViewport`, `canPan`, `viewWindow`.
    - `src/components/plan-graph.tsx`: `PlanGraph` (react-native-svg: rectangles with no corner rounding, the desktop arrowhead as a `Marker`, the blurred yellow glow with `FeGaussianBlur`, which works on iOS). `PlanBlock` (the transcript row: the one-color graph in a sideways scroll view, the tap target inside it; the text card when the layout fails). `PlanSheetGraph` (the graph above the list; pinch and drag with react-native-gesture-handler `usePinchGesture` and `usePanGesture` on the JS thread, two nested detectors with `simultaneousWith`; the list stops its scroll while a gesture runs). `src/components/plan-sheet.tsx` has a `GestureHandlerRootView` inside the modal.
    - Tests: `tests/plan-graph.test.tsx` (27: geometry, error state 14 with a layout that throws, a dangling edge, a cycle, repeated ids and edges, the scale range and a wide graph, the one-color block, the statuses and the glow, error state 16, the sheet with the graph and with the list only, the pinch and drag math). `tests/setup/gestures.ts` gives the gesture library no Reanimated in Jest. Jest: 422 pass.
    - Found and fixed in the check:
      1. The first version used the iOS zoom scroll view. iOS scales the drawn picture, so the graph was blurred at 4x. Now the SVG keeps the size of its frame and the zoom changes its viewBox: the text stays sharp at each zoom.
      2. A JS `PanResponder` got no gesture in the sheet: the SVG kept the JS responder, and the native scroll view of the list cancelled the touches. Native recognizers (react-native-gesture-handler) fix this.
      3. react-native-svg kept the old fill of a `Rect` and a `Text` in a `G` when only the color changed (dark mode drew white boxes). The SVG now has a key from the mode and the statuses, so a change draws a new SVG.
- **F. Acceptance.** Jest for each slice and each error state. Maestro screenshots of a scripted lesson with Markdown, code, math, Mermaid, the probe card and the plan.
  - **Done except the user check (2026-11-15).**
    - Jest: each of the 17 error states has a test (the test names start with the state number, in `tests/markdown.test.tsx`, `tests/code-highlight.test.ts`, `tests/math-html.test.ts`, `tests/island-messages.test.ts`, `tests/island-runtime.test.ts`, `tests/islands.test.tsx`, `tests/probe-card.test.tsx` and `tests/plan-graph.test.tsx`). New: `tests/golden-transcript.test.tsx` (7). The fork's 2 recorded sessions go through `projectView`, `transcriptRows` and `Transcript` with no plain fallback, no failure note, no raw record and no console error; the recorded plan draws as a graph and the recorded `probe_done` as the folded card. The fork's tool-rendering regressions (model text with math and escapes) draw as Markdown with no fallback. Jest: 429 pass.
    - Maestro: `e2e/rich-lesson.yaml` (`npm run e2e:rich -- --device <udid> --test-output-dir e2e/screenshots/<phone>`) runs the teach flow, then takes 7 screenshots: the probe card open, the plan block, Markdown and code, the table, math, Mermaid (the good chart and the broken one), and the Plan sheet graph with the glow. Maestro puts them in `<dir>/<run>/rich-lesson/takeScreenshot/` (not in git). It passes on the iPhone SE (3rd generation) and the iPhone 17 Pro Max. `scripts/e2e-test.sh` now passes extra Maestro options.
    - Flow facts: Maestro reads a text selector as a regex that must match the whole text (write `.*Image blocked: moon.*`, not `[Image blocked: moon]`). Maestro counts an element under the composer as visible, so a tap on it can hit the composer: move the target into the top half of the screen first.
    - Seen on the SE: the Mermaid chart is wider than the screen; it keeps its text size and scrolls sideways inside its island (checked by hand), as designed (error state 15).
    - CI: the first session screen test in `tests/app-session.test.tsx` took more than 5 s on the CI runner (about 1 s on the Mac), because it loads the whole rich renderer. The file now has a 20 s limit.
    - Done (2026-11-17): the user checked real lessons on the iPhone (Release build with `8c452a0`): the rich blocks and the wide content viewers. Claude cannot run a real lesson alone: it needs a model sign-in or an API key, and no key or local model is on this Mac (checked 2026-11-15).

New native modules: `react-native-svg`, `react-native-webview`, `expo-clipboard`. Add them with `npx expo install`. They need a new dev build.

**Error states.** Each one gets a clear message (`userMessage`) and a test.

1. Unclosed fence or partial Markdown while a reply streams: a code block that is still in progress. Raw Markdown does not flicker on screen.
2. The renderer throws on a message: an error boundary shows that message as plain text (`teacherText`). The rest of the transcript still shows.
3. Unknown code language: a plain mono block with line numbers and no colors.
4. The highlighter fails, or the code is longer than a size limit: a plain block. The app does not freeze.
5. Remote images: blocked, with "[Image blocked: alt]", as on the desktop.
6. Links: only `http`, `https` and `mailto` open. Other schemes show as text. A link that does not open: "Could not open the link."
7. Raw HTML in the text: shown as text, never run.
8. A math error, or the island does not load: the TeX source in mono and "The phone cannot show this formula."
9. A Mermaid parse error or a time-out: "The phone cannot draw this diagram.", the source folded, and Try again.
10. The WebView process stops: load it again one time, then use the fallback of 8 or 9.
11. The island's height message is missing or wrong: a minimum height, and the content scrolls inside it.
12. The island tries to open a page: blocked. No network (CSP). Model text goes in only as escaped data.
13. `probe_done`:
    - Still writing: "Writing the assessment…"
    - Malformed (`output-error`): "The assessment was malformed. The prober sent a corrected one."
    - Refused (`ok: false`): "The prober retried with a corrected assessment." The desktop shows the raw `output.error`; the phone does not (`AGENTS.md`, "Error states").
    - Finished (`output-available`, `ok: true`) but the input does not parse: "The phone cannot show this assessment." (The desktop shows "Writing the assessment…" here.)
    - No summary: the strands only. An empty strand list does not parse (see the fact above).
    - The renderer throws on one strand: the slice A error boundary shows that text plain; the other strands still show.
14. Plan graph: the layout throws, so the Plan sheet shows the list only; an edge to a missing node is dropped; a cycle draws each node one time; a wide graph scrolls inside its block.
15. Wide tables or long code lines scroll inside the block. The page never scrolls sideways.
16. The light or dark mode changes: the code colors and the Mermaid theme draw again.
17. Copy fails: "Could not copy." Copy never copies a blocked image URL or a raw tool record.

Acceptance: golden-fixture sessions render without errors; each error state above has a Jest test; Maestro screenshots of the scripted lesson; the user checks one real lesson on the Simulator.

### Loading states: top-to-bottom reveal (2026-11-15)

- User decision 2026-11-15 (after animated examples of 4 options): the transcript shows top to bottom. A block shows only when it and every block above it are drawn, so content grows only at the bottom and nothing pushes the text. The block at the front waits at most 1.5 s (`REVEAL_LIMIT_MS`); then it shows its own loading box and the blocks under it go on.
- Code: `src/lib/reveal-gate.ts` (the order and the time limit, pure), `src/components/reveal.tsx` (`RevealProvider` in the session screen, `RevealSlot`, `RevealScope` for a text row, `useReportReady`). A text row is one slot for each top-level Markdown block; every other row is one slot. A hidden slot stays mounted in its place with no height, so its island loads and measures itself. A block that was hidden fades in (200 ms; none with Reduce Motion).
- Reporters: `MathIsland` (first height), `MermaidIsland` (drawn or failed; a streaming fence is ready), the Markdown table (measured columns), `PlanBlock` (width). A far island counts as ready (it loads later); `useNearScreenState` tells "not measured yet" from "far".
- A formula that is not drawn yet shows a quiet box with the size of its text, never the TeX source. The source shows only for a formula that cannot load or that KaTeX cannot draw (error state 8).
- Tests: `tests/reveal-gate.test.ts`, `tests/reveal.test.tsx`; the screen tests set the limit to 0 (Jest has no layout). Simulator: `npm run e2e:rich` passed on the Pro Max and the SE; a frame series of a session open shows the top-to-bottom growth with no jumps.

### Wide content: fit and zoom (2026-11-16)

User decisions: see "Wide-content decisions" at the top of this issue (A for all four).

Slices:

- **A. Fit.** Code: one row for each source line (the number and the wrapped text), no sideways scroll. Tables: `fitColumns` (pure, `src/lib/table-fit.ts`): the measured one-line widths; when they are wider than the block, the text shrinks to 13 pt at the smallest, then narrow columns keep their width and the wide columns share the rest (their words wrap). Mermaid: the chart takes the island width (`width: 100%`, never wider than its natural size). Plan block: always fit (no 10 pt floor in the transcript; the Plan sheet keeps its floor).
- **B. Viewer shell.** `ExpandButton` (top right of a code block, a table that was shrunk or wrapped, a drawn Mermaid chart, a plan block, a display formula wider than the block). `ZoomViewer`: a full-screen modal with Close, the block kind, Fit and Copy.
- **C. Native zoom** (code with no wrap, tables at their natural widths, the plan graph): the zoom math of the Plan sheet moves to `src/lib/zoom-viewport.ts` (fit is the floor, zoom up to 4, drag stops at the edges, pinch keeps the point under the fingers) plus double-tap (zoom to 2.5 at the point, or back to the fit). Code and tables draw again at the new text size when a pinch ends (sharp text); during the pinch a transform shows the change. The plan graph keeps the viewBox zoom.
- **D. Web zoom** (Mermaid and math): the island page in a viewer variant with WebKit's own pinch zoom (`user-scalable=yes`, up to 4). WebKit draws the vector again at each zoom (sharp). Check double-tap on the Simulator.
- **E. Landscape in the viewer.** `expo-screen-orientation`: the app stays in portrait; the viewer unlocks while it is open. `app.json` orientation `default`. Native change: new dev builds on both Simulators and a new Release build.
- **F. Acceptance.** Jest for each slice and each error state; `e2e/wide-content.yaml` (Maestro) screenshots of the fitted blocks and the viewer on the SE and the Pro Max; the user checks on the iPhone.

Error states (each has a message or a clear behavior, and a test):

- W1. A fence that is still open (streaming): the code wraps as it grows; no expand button until the fence closes. A streaming Mermaid fence has no button.
- W2. The table is not measured yet: the first guess of the widths, fitted the same way; no button until the measure comes.
- W3. A word longer than its column: it breaks inside the word (iOS does this); the table never scrolls sideways.
- W4. The viewer's island cannot load or draw: "The phone cannot draw this diagram." (or "… show this formula.") in the viewer, with Close.
- W5. The plan layout fails: the text card, no button (as error state 14).
- W6. Very large code (over the highlight limit): plain text in the block and the viewer; the viewer still zooms.
- W7. The screen turns while zoomed: the viewer goes back to the fit for the new size.
- W8. The orientation lock fails (the module throws): the viewer stays in portrait and still works. The error goes to the console, never to the screen.
- W9. The block changes while the viewer is open (a new streamed text): the viewer keeps the content it opened with.
- W10. The page never scrolls sideways (error state 15 stays true, now with no scroll inside the blocks either).

State (2026-11-16):

- A to E done in code. `src/lib/table-fit.ts`, `src/lib/zoom-viewport.ts` (moved from `plan-graph.ts`, which re-exports it; plus `doubleTapViewport`), `src/components/zoom-viewer.tsx` (`ExpandButton` with test id `md-expand-<kind>`, `ZoomViewer`, `NativeZoomPane`), `src/components/viewer-orientation.tsx`. `CodeLines` in `markdown.tsx` (one row for each line; `codeWidth` uses the JetBrains Mono advance 0.6 em). `TableRows` is shared by the block and the viewer. The island pages have viewer variants (`MATH_VIEWER_HTML`, `MERMAID_VIEWER_HTML`, viewport `maximum-scale=4, user-scalable=yes`; `fitToScreen` in `common.js`); the math page sends `{type:"wide"}` for a display formula wider than the island. `WebIsland` has a `fill` mode.
- Native change: `expo-screen-orientation` (plugin `initialOrientation: PORTRAIT_UP`), `app.json` orientation `default`, `ios.requireFullScreen: true`. The prebuild gives the four orientations in Info.plist; the ATS "pinned" policy, the mic and local-network keys stay.
- The rich lesson (`LH_E2E_RICH=1`) now has a 4-column table and a wider Mermaid chart. New flow: `e2e/wide-content.yaml` (`npm run e2e:wide`).
- Builds: the new dev build is on both Simulators (2026-11-17). No native change since then.
- F done (2026-11-17): `npm run e2e:wide` passes on the Pro Max and the SE (13 screenshots each; contact sheets in `e2e/screenshots/sheets/`, not in git). Maestro 2.12.1 accepts `setOrientation` and `doubleTapOn`. The run found and fixed:
  - The double-tap never worked. The gesture handler waits only 200 ms for the second tap on iOS (the docs say 500). Maestro's gap is 253 ms. Now `maxDelay: DOUBLE_TAP_MAX_DELAY_MS` (350, in `zoom-viewport.ts`).
  - The Mermaid chart was smaller in the viewer than in the lesson: `width: 100%` in the flex-centered page gave WebKit's default 300 px. The viewer SVG now has its natural width; `#root { margin: auto; }` centers it and keeps a zoomed chart reachable on the left.
  - WebKit has no double-tap zoom on a `width=device-width` page, and its `dblclick` missed some slow double-taps. `zoomOnDoubleTap` in `common.js` uses the native rule (second press at most 350 ms after the first release, within 30 px) and CSS zoom (2.5 times the fit, around the tapped point, then back to the fit). The app sends `doubleTapZoom` and `doubleTapMs` in the viewer data (`WebViewerPane`). `touch-action: manipulation` keeps WebKit's own double-tap off.
- Code viewer fit (user decision 2026-11-17, from mockups; this changes decision 4 for code): option B. At the fit the code text is 11 pt at the smallest (`CODE_VIEWER_MIN_SCALE` in `markdown.tsx`); a longer code line goes past the edge and a drag moves it. A comment line is text: it wraps at its words to the screen width of the fit, and the line number shows only on its first part. A comment at the end of a code line stays on that line (user choice: "End comments stay"). The lesson block keeps its wrap of all lines.
  - Code: `src/lib/code-comments.ts` (`commentLines`, pure: `//` and `/* */` in C-family languages, `#` in shell, Python, YAML and more, `--` in SQL and Lua; with no language or an unknown one, `//` and `# `). `codeWidth` skips the comment lines. `NativeZoomPane` has `minBase` (the fit floor) and `fillWidth` (the content is at least the frame width, so short code does not center); `render(scale, screenWidth)` gets the frame width of the fit. `CodeLines` has `wrapRows` and `rowWidth`.
  - Simulator: `npm run e2e:wide` passes on the SE and the Pro Max with this change. On the SE the comment wraps in two rows and the code goes past the edge at 11 pt. One SE run of three missed Maestro's double-tap (the screenshot after it did not change); the other two zoomed. Check the double-tap by hand on the iPhone.
- Release build with `8c452a0` installed on the iPhone over Wi-Fi (2026-11-17).
- User check on the iPhone (2026-11-17): "the zoom feature works well". The user first saw no sideways drag at the fit, then said it is probably not a bug. On the SE Simulator a drag at the fit moves a long code line with no zoom (new step `08b-code-drag` in `e2e/wide-content.yaml`, `9c68e0b`). On the iPhone 13 Pro Max (428 pt) the code of that lesson probably fit at 11 pt, so nothing was past the edge.
- User check on the iPhone, part 2 (2026-11-17): all pass. A drag at the fit moves a code line longer than the screen. The Mermaid and math viewers zoom, drag and go back with Fit. A turn while zoomed goes back to the fit for the new size, and the page never scrolls sideways. Copy gives the full code with no line numbers.
- Wide content is done (2026-11-17), and with it issue 05.
- Tests: `tests/table-fit.test.ts`, `tests/zoom-viewer.test.tsx` (W1, W2, W4, W5, W7, W8, W9, the double-tap delay, the viewer data, the 11 pt floor and the comment wrap), `tests/code-comments.test.ts`, page-script tests in `tests/island-runtime.test.ts` (also the page double-tap and the viewer CSS), `tests/helpers/code-text.ts`. Jest 617.

## 06 Practice on the phone `done`

Blocked by: 04.

- New practice session; `problem` dock with thinking submissions; `conclude` with solution reveal; Next problem; dismiss.
  Acceptance: Maestro E2E for one practice problem with the fake provider.

### How the desktop does it (fork, read 2026-11-15)

- Start: `POST /api/chats` with `kind: "practice"` (fork `components/home.tsx`, `new-session.tsx`). Graph picks (`graphContext`) come with issue 08 (graph list). The phone starts practice from text only.
- The practice agent has two tools (`src/agent/tools/practice.ts`): `problem` (statement, mode, target, modelSolution; it ends the turn) and `conclude` (outcome, verdict, rung, missClass, retest). Only one problem can be active. `activeProblemOf` (shared) is the gate.
- The dock (`components/practice-dock.tsx`): an active problem replaces the composer. "PROBLEM" eyebrow and the statement (Markdown and math), then "YOUR THINKING" field and "Submit thinking". It sends `{ type: "thinking", problemCallId, text }`. Each submission starts a turn. The model solution is never shown before `conclude`.
- Transcript (`components/practice-cards.tsx`, `src/core/view.ts`): `tool-problem` (problem card), `data-practice-thinking` (thinking row), `tool-conclude` (eyebrow "CONCLUDED", outcome chip, verdict at 50%, "MODEL SOLUTION" from `part.reveal`, and a "METADATA" box: mode, targets, outcome, hint rung, miss class, retest). Outcome "dismissed" shows only "Problem dismissed." `data-practice-next` shows a centered "→ NEXT PROBLEM" line.
- Next problem (`components/composer.tsx`, `chat.tsx` `nextReady`): in the practice pause (practice kind, no problem, no question, no turn, no compaction, at least one problem posed), an empty composer shows a green "NEXT PROBLEM →" button. It sends `{ type: "next" }`. Text in the field makes it the normal send again.
- Dismiss: Esc and a confirm on the desktop. `SessionModel.dismissProblem` adds the `problem-dismissed` marker and calls `POST /api/chats/:id/dismiss` with `dismiss-problem` (the gateway allows it). No turn starts. During a turn, the desktop also stops the turn (the Mac parks the dismissal and answers 202).
- Plugin problems (`pluginProblem`) need plugins. The gateway refuses plugin routes, so the phone does not run them.

### Slices

- A. Start a practice session: a second "New practice" button on the home screen, next to "New session" (user decision 2026-11-15, option B). It opens the new-session screen in practice mode (title "New practice", "What do you want to practice?", "Start practice"). The screen has no switch.
- B. Transcript rows: problem card, thinking row, conclude card with outcome chip, verdict, model solution and metadata, the dismissed line, the Next problem line. Golden transcript test. Metadata: a tap on "METADATA" opens the rows inside the card, a second tap closes them (user decision 2026-11-15, option A).
- C. Practice dock: statement, thinking field, Submit thinking, Dismiss with a confirm, the waiting states. A long statement scrolls inside the dock at a maximum of about 35% of the screen height. A chevron collapses the dock to a slim "PROBLEM · statement…" bar; a tap on the bar opens it again, and the thinking text stays (user decision 2026-11-15, option A). Dismiss: a quiet "Dismiss" text button in the PROBLEM row opens an iOS alert (Cancel / Dismiss) (user decision 2026-11-15, option A).
- D. Next problem button in the practice pause: a wide green "NEXT PROBLEM →" button over the composer (user decision 2026-11-15, option B). The composer stays, so a question about the last problem is also one tap. The rule is the desktop's `nextReady`; the button waits while the Mac compacts. Done.
- E. Fake Mac practice script, Maestro flow `e2e/practice.yaml` (pose, thinking, conclude, Next problem, second problem, dismiss), screenshots on the SE and the Pro Max. Done.

### State (2026-11-15, after slices D and E)

- Done: slices A (`aefab87`), B (`2def412`), C (`b6a7516`), D (`bff1b1a`) and E (the slice E commit). Jest 505 pass; format, lint and typecheck are clean.
- Slice D: `nextReady` and `sendNext` in `use-session.ts` (a refused or lost `next` is unsent, so Try again sends it again or reads the session); `NextProblemButton` in `src/app/session/[id].tsx`.
- Slice E: the practitioner script in `scripts/e2e-mac.ts` (`PRACTICE`: pose, conclude, closing words, a second problem, a third problem). `e2e/practice.yaml` (`npm run e2e:practice`) passed on the SE and on the Pro Max. Contact sheets: `e2e/screenshots/practice/se.png` and `promax.png` (the folder is not in git).
- Found in the Simulator check and fixed: the header showed the phase ("PROBING") in a practice session. It now shows the desktop's "PRACTICE" tag with a dumbbell.
- Desktop parity, not a bug: "Problem dismissed." shows only after the next input. The Mac adds the dismissed conclusion with that input (fork `view.ts`, `problem-dismissed` is UI-only). The flow checks it after the next Next problem.
- Maestro note: on the first Pro Max run the pairing text did not reach the field (no request was sent, so the code stayed unused). The second run with the same test Mac passed.
- No native change: the dev builds on both Simulators are still current.
- User check fix: after Dismiss, a fast Next problem reached the Mac before the dismissal (the first dismiss request on `next dev` compiles its route), and the Mac said a problem was still active. Next problem now waits until the Mac accepts the dismissal (`dismissing` in `use-session.ts`).

### Error states

| State                                                                        | What the learner sees                                                                                                                                                         | Test                             |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| The Mac refuses the new practice session (no model set, server error)        | The New session error banner from `describeError`. The text stays.                                                                                                            | Jest, new-session screen         |
| The Mac refuses a thinking submission (the problem is no longer active, 409) | The thinking text stays in the field. Banner: "This problem is not active anymore. Read the session again." with Try again (sync).                                            | Jest                             |
| Network loss while the thinking goes out                                     | The text stays in the field. The usual connection banner with Try again (resend).                                                                                             | Jest                             |
| The Mac compacts                                                             | Submit thinking and Next problem wait: "The Mac is making the history shorter…"                                                                                               | Jest                             |
| The turn after a submission fails                                            | The existing failed-turn banner with Try again (retry-turn). The problem stays active.                                                                                        | Jest                             |
| Dismiss fails (network, server error)                                        | Banner from `describeError` (never the raw "The dismissal failed (500)." text). The dock comes back after the sync.                                                           | Jest, `tests/user-error.test.ts` |
| A turn runs while a problem is active                                        | The dock hides and the composer shows (steer and Stop), as for a question. After the turn, the dock comes back with the thinking field and Dismiss.                           | Jest                             |
| Next problem refused (a turn or a problem is active on the Mac)              | Banner with Try again (sync).                                                                                                                                                 | Jest                             |
| Next problem while the dismissal is still on its way to the Mac              | Next problem waits (disabled) until the Mac accepts the dismissal. Without this, `next` can reach the Mac first and the Mac refuses it (found in the user's Simulator check). | Jest                             |
| A `problem` call with bad input (the agent gets an error and tries again)    | The quiet tool error row. No dock.                                                                                                                                            | Jest, transcript                 |
| A problem card or a conclude card with missing fields                        | The card shows what it has. No chip for an unknown outcome. Never raw data.                                                                                                   | Jest, transcript                 |
| A plugin problem (made on the Mac)                                           | Panel: "This problem uses a plugin. Work on it on the Mac." with Dismiss. No thinking field.                                                                                  | Jest                             |

## 07 Dictation `doing`

Blocked by: 04.

- On-device speech recognition into the active field (thinking, answer, reading thinking, composer). Default.
- Optional Deepgram: `GET /api/stt/token` through the gateway, WebSocket with the shared URL builder, native PCM capture.
  Acceptance: E2E injects an audio file and checks the text in the thinking field.

### Facts (2026-11-16)

- Desktop (fork `components/dictation.tsx`): Deepgram only. One primary target: the open question's field (text mode: the answer; select modes: "Your thinking"), else the composer. The text is deferred: the finals collect while you speak and go into the field once, when you stop. While it records, the desktop shows only a red Stop pill and a level meter (no live text). Esc cancels and drops the text. Deepgram: `nova-3`, `endpointing=300`, no interim results, token as WebSocket subprotocol `["bearer", token]`, `CloseStream` on stop, then a 3 s safety close. Language comes from the Mac setting `dictation.language` (`"en"` by default, `"multi"` possible).
- The gateway already allows `GET /api/stt/token` and `GET /api/settings`. No fork change is needed. The token route answers 503 when the Mac has no `DEEPGRAM_API_KEY`.
- iOS SDK 26.5 (checked in the swiftinterface): `SpeechAnalyzer`, `SpeechTranscriber`, `DictationTranscriber`, `SpeechDetector`, `AssetInventory` (model download: `status`, `assetInstallationRequest`), `supportedLocale(equivalentTo:)`, `bestAvailableAudioFormat`, and `start(inputAudioFile:finishAfterFile:)` (an audio file as input: the E2E path). All iOS 26 and later.
- The app supports iOS 16.4 and later. The user's iPhone has iOS 26.5.2.
- The iOS keyboard already has its own dictation mic. The app's button adds what the keyboard does not: no keyboard on screen, the meter, and one target as on the desktop.
- Community library `expo-speech-recognition` 58.0.1 (SFSpeechRecognizer) was looked at and not chosen.

### Decisions (user, 2026-11-16)

- Engine on the phone: Apple SpeechAnalyzer in our own Swift module (like `modules/pinned-fetch`), on the device only. On iOS 16–25 the app shows no on-device engine (the keyboard mic still works).
- Behavior as on the desktop: tap the mic, speak, tap Stop, the text goes into the target field once. No live text.
- Placement: option C. One mic button in the composer row, next to Send. While it records, the composer row shows Stop and the meter. The lesson screen hides the composer while a question or a problem is open, so each dock has the mic next to its main button (question: Send answer; practice: Submit thinking; reading: Open). One mic on screen at a time (user, 2026-11-16, after the dock mockup).
- Deepgram is part of issue 07 (not a later issue).
- The engine choice is a new "Dictation" section in the existing Settings screen: the engine, the language from the Mac, and the model state. Default: on this iPhone.

### Error states (each gets a user message and a test)

| State                                                                                           | Message and behavior                                                                                 |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Microphone access refused                                                                       | "Microphone access is off. Open Settings" (opens the app's iOS settings).                            |
| Speech recognition access refused (if SpeechAnalyzer needs it; slice A finds out)               | "Speech recognition is off for LearnHarness. Open Settings".                                         |
| iOS older than 26 with the on-device engine                                                     | The mic shows the reason: "Dictation on the iPhone needs iOS 26. Use Deepgram or the keyboard mic."  |
| The language has no on-device model                                                             | "The iPhone has no speech model for this language." The Settings section shows the same.             |
| The model download fails (no network)                                                           | "Could not get the speech model. Connect to the internet and try again."                             |
| The model download is canceled                                                                  | The row goes back to idle. No message.                                                               |
| No speech heard                                                                                 | "No speech heard." The field does not change.                                                        |
| An interruption (a call, Siri, another app takes the audio)                                     | The run stops and keeps the text so far.                                                             |
| The app goes to the background during a run                                                     | The run stops and keeps the text so far.                                                             |
| The target field goes away during a run (the question was answered on the Mac, the dock closed) | The text goes into the composer, not lost.                                                           |
| Deepgram: the Mac has no key (503)                                                              | "Dictation needs a Deepgram key on the Mac."                                                         |
| Deepgram: the Mac is not reachable                                                              | The normal connection message (`describeError`).                                                     |
| Deepgram: the token grant fails (502)                                                           | "Deepgram did not answer. Try again."                                                                |
| Deepgram: the socket fails or the network goes during a run                                     | The run stops and keeps the finals so far: "Dictation stopped: the connection to Deepgram was lost." |
| A second start while a run is on (double tap)                                                   | Ignored (one run at a time, a generation counter as on the desktop).                                 |

### Slices

- A. Spike: Swift module `modules/speech` with SpeechAnalyzer and SpeechTranscriber: permission, model status and download, start from the mic, levels, stop with the final text, start from an audio file. Check on the Simulator and on the iPhone. Record what needs which Info.plist key.
- B. TypeScript dictation core (pure, Jest): phases, generation counter, the target registry (dock field or composer), the deferred buffer, the error mapping to user messages.
- C. UI: the mic in the composer row, Stop and the meter while it records, the download row, the error line. Wire the targets (answer, thinking, reading thinking, practice work field, composer). Check on the SE and the Pro Max.
- D. Settings: the Dictation section (engine, language from the Mac, model state and download).
- E. Deepgram: native PCM capture and a native WebSocket in the Swift module, only to `wss://api.deepgram.com` (fixed in native code), token from the gateway through the pinned fetch. Update `docs/TRANSPORT-SECURITY.md` (a new network path: audit, guards, test).
- F. E2E: a Maestro flow that feeds an audio file (a dev-build-only input) and checks the text in the thinking field. Then the user's check on the iPhone.

### State (2026-11-16)

- A: done. `modules/dictation`: `DictationEngine.swift` (no Expo code; SpeechTranscriber where the device has it, else DictationTranscriber; model status and download; microphone and audio-file runs; RMS levels) and `DictationModule.swift` (permissions, audio session, interruptions, events with a run id). `npm run test:native-dictation` runs the engine on macOS with a `say` file. The engine logs facts (engine, locale, counts; never the text) with `os.Logger`, category `dictation`.
- Facts found: an Intel Mac has only DictationTranscriber (`SpeechTranscriber.isAvailable` is false). The iOS Simulator runs DictationTranscriber on a file but gives 0 finals (the same code on macOS gives the text). So the Simulator flow uses a scripted engine (`src/lib/dictation-scripted.ts`, dev builds only, `EXPO_PUBLIC_LH_E2E_DICTATION_TEXT`), and the native engine is checked on macOS and on the iPhone. `AVAudioApplication` needs iOS 17, so the module uses `AVAudioSession` for the permission (the pod targets iOS 16.4). A pod named `Speech` would hide Apple's `Speech` module: the pod is `Dictation`.
- B: done. `src/lib/dictation.ts` (phases, generation counter, deferred text, owner and orphan text, error codes to messages, a 5 s stop safety net), `src/lib/dictation-language.ts` (the Mac's `dictation.language`, the last known one offline, `multi` = the phone's language). Tests: `tests/dictation.test.ts`, `tests/dictation-language.test.ts`, `tests/dictation-scripted.test.ts`.
- C: done. `src/components/dictation.tsx` (MicButton, DictationRow with Stop and the meter, the download row, DictationProblemLine with Open Settings), `src/lib/dictation-context.tsx` (one controller; the app going to the background stops the run), `src/lib/native-dictation.ts` (the native module; tests mock it). The mic is in the composer, the question dock, the reading bar and the practice dock. `e2e/dictation.yaml` passed on the Pro Max and the SE before slices D and E.
- D: done. `src/lib/dictation-settings.ts` (the engine choice in the Keychain, key `lh.dictation.engine`, default on the iPhone), `src/components/dictation-settings.tsx` (the Dictation section in Settings: engine rows, the language from the Mac, the model state and a Download button). The model label "Downloaded" (not "On this iPhone", which is the engine's name).
- E: done in code. `modules/dictation/ios/DeepgramRun.swift` (socket only to `wss://api.deepgram.com/v1/listen` with the desktop's parameters, token as the `bearer` subprotocol, the system's certificate check, audio kept while the socket opens, `CloseStream` then a 3 s safety close), `MicrophoneCapture.swift` (shared by both engines), `startDeepgram` in `DictationModule.swift`, `src/lib/dictation-deepgram.ts` (the token from `GET /api/stt/token`; 503 = no key). Deepgram works on any iOS. Security: `docs/TRANSPORT-SECURITY.md` "Deepgram", and `tests/transport-security.test.ts` allows native network code only in `PinnedSession.swift` and `DeepgramRun.swift`. Checked on macOS: with `NSAllowsArbitraryLoads`, `performDefaultHandling` still refuses a self-signed certificate.
- Tests: Jest 575 (`tests/dictation*.test.ts`, `tests/app-dictation.test.tsx` with the fake Mac's `/api/settings` and `/api/stt/token`), `npm run test:native-dictation`, `npm run test:native-deepgram`. In a full parallel Jest run, `app-pairing`, `golden-transcript` and `markdown` can fail from load on this Intel Mac; they pass with `--runInBand`.
- F: done (2026-11-16). `npm run e2e:dictation` and `npm run e2e:dictation-settings` pass on the Pro Max and the SE. The first SE run failed at pairing (the known first-launch problem: Maestro typed the pairing text before the field was ready); it passed with a new `e2e:mac`. The new Release build (bundle 12:27) is on the iPhone (over Wi-Fi). The user's check on the iPhone passed: the on-device mic in a real lesson gives the text, and the run does not stop when the user scrolls.
- Not done: the Deepgram check on the iPhone. The user has no Deepgram key yet (user decision 2026-11-16: later). When the user has a key: put it on the Mac (Settings, Keys), select "Deepgram" in the phone's Settings, and speak the same sentence. To read the phone's logs after a failure: `sudo log collect --device-udid <iPhone UDID> --last 10m --output <dir>`, then `log show --predicate 'category == "dictation"'` on the archive (needs the user's Mac password).
- Next: the Deepgram check waits for the user's key. Issue 05 is done (2026-11-17).
- User remarks 2026-11-16: the keyboard mic stops when the user scrolls; the app's mic must not (it stops only on Stop, the background, or an iOS interruption). Check this on the iPhone. The user finds the iOS keyboard dictation poor and wants to compare Deepgram (and asked about Speechify; its engine is not known).

## 08 Graph list, cost and context `done`

Blocked by: 03.

- Graph list and chain table from `GET /api/graph`; session cost and context use from the chat record.
  Acceptance: values match the desktop for the golden fixtures.

### Facts (fork `679599b`, read 2026-11-17)

- `GET /api/graph` returns `GraphSnapshot` (`src/core/contracts/graph.ts`): `propositions` (the chain table's list), `nodes` (also derived `arg_` nodes), `chains`, `sessions` (chat id to title), `fileSources`, `nodeSessions`, `clusters`, `positions`. There is no mastery or status level (removed upstream on 2026-09-27). The route comment about "understanding observations" is out of date.
- The desktop has no "graph list". Home is the canvas graph (`components/graph-view.tsx`) or `MinimalHome` (counts only). The chain table (`components/chain-table.tsx`) is an overlay from a "Chains" button. It groups chains by source (the birth session of the conclusion, inside the user's folders from `GET /api/graph/sources`), then chain lines (`A ∧ B ⟹ C`, KaTeX), then the statements. Columns: Name, Props, Created. Sort by name ascending first; fuzzy search over name, aliases, statement and source; practice sources are hidden; empty text "No matching chains."; header "N chains · M nodes". Nothing in it opens a session.
- The pure helpers are in the fork's `src/core` with no DOM or `node:` import: `chainsForSelection`, `formatChainLine` (`chains.ts`), `fuzzyScore` (`fuzzy.ts`), `sourceFileLabel` (`source-label.ts`), `chainSourceDirectory` (`source-organization.ts`). Import the files directly: the core barrel (now `@orbitutor/core`) brings `node:crypto`. The sort, group and filter code is inside the component (`chain-table.tsx` lines 188 to 296), not in `src/core`.
- Session stats: `components/stats-bar.tsx` under the composer, `38k / 200k · $0.0123`; a tap opens "Session stats" (context, total cost, cache hit rate, unpriced turns, one row for each turn). Cost: `GET /api/chats/:id` already has `pricing` (`SessionPricing`, `sessionCost(chat)`). The dollars come from the Pi model catalog on the Mac, so the phone shows `pricing` and does not compute it. Context: `measuredContextTokens` (`src/core/context-usage.ts`, React Native safe) over the messages; the limit from `GET /api/models` (`catalogLimits`, `contextLimitForModel`); Claude Code CLI models use `cliContextWindowOf` (`native-messages.ts`, many imports). The format helpers are in `components/stats-bar.tsx` and `components/usage-format.ts` (pure, but in `components/`).
- Graph pipeline cost: `GET /api/graph/costs` (`GraphCostSummary`: extraction and audit dollars, recent runs). Runs in progress: `GET /api/graph/status` (queued, extracting, waiting, auditing, merging). The desktop refreshes them on the `activity-changed` event.
- The gateway allows `GET /api/graph`, `/status`, `/sources`, `/costs` and `/api/models`. It refuses all graph writes (delete node or source, rename, folders, positions, render settings, import). Issue 08 is read only.
- Golden fixtures: `../learnharness/tests/fixtures/golden-data/` (2 chats, about 282 node lines, 160 chain lines, 4 notes sources with 8 extraction runs). The fork's test checks only counts and shapes. Many nodes come from chats that are not in the fixture: their source is `missing` and shows as "unlabeled". No expected graph, cost or context values exist yet.

### Decisions (user, 2026-11-17, after the mockups)

The app gets a tab bar (issue 20). Issue 08 now lives in the **Graph tab**. The choices below were asked first; the answers:

- 1 is replaced by the tab bar (issue 20).
- 2B: two-line chain rows with search and a sort menu (the Chains screen opens from the Graph tab).
- 3A: one stats line under the composer and a stats sheet. Usage also goes in Settings.
- 4A: the cost chip and the run rows (on the Graph tab).
- 5: TeX as text in the list, math in an opened chain.
- 6 changed: the Graph tab shows the connectivity graph canvas, as the desktop (with Search, Chains, the cost chip). The canvas needs its own design step: mockups and a tech choice (for example Skia with gesture handler, or the desktop canvas code in a WebView) before code.
- Slice A (fork: chain rows and stats helpers into `src/core`) runs in the side session `fork-chain-rows` (`local_162677a1`, started 2026-11-17).

### Decisions (user, 2026-11-19, from the Graph tab mockups)

Ten mockups at 375 pt, light and dark: the canvas at fit zoom and zoomed in, the node card as a sheet and as a floating card, search, the cost sheet, Chains with the sort menu, an opened source, the session stats sheet, and the empty and error states.

- Canvas: **Skia** (`@shopify/react-native-skia`, an Expo SDK 58 module) with gesture handler and Reanimated (D-016). Read only: the phone draws the positions that the Mac saves (`snapshot.positions`, the desktop ledger) and computes no layout. It never writes positions. Nodes with no saved position get the desktop seed (`seedMissingNodePositions`). Draw layers as the desktop: session regions, edges with arrowheads, nodes, node labels (zoomed in) and region labels (zoomed out), faded on one zoom gate. Pan with one finger, pinch to zoom, double tap to fit.
- Controls over the canvas, as the desktop: the search field and "Chains" in one row; under them at the right, the cost number and one pill for each run in progress. The gear (Settings) stays in the header.
- Search: the desktop match on name and statement (`isNodeVisible`); other nodes hide; "N of M nodes" under the field; no match: "No matching nodes."
- Node card: a **bottom sheet** (option A): the name, the statement with math, then "Sessions": a session row opens the session, a notes file row is plain text. No sessions: "No sessions recorded." No delete (the gateway refuses graph writes).
- A session row opens the session **at the node's message** (the desktop `propositionSessionHref`). The paged draw (D-014) loads the page with that message first; the model input does not change. If the message is not in the record, the session opens at its normal position.
- Look: the fork's **default render settings** (`DEFAULT_RENDER_SETTINGS`), sized for the phone. No new gateway route.
- Cost: a tap on the cost number opens the cost sheet (stage totals and recent runs, the desktop `GraphCostPanel` numbers). Read only.
- Chains: a pushed screen from the Graph tab. The desktop folder groups, two-line source rows ("41 props · 2026-11-10"), search, and a sort menu (Name, Props, Created; a second tap turns the order). An opened source lists its chain lines with TeX as text; an opened chain shows its statements with math, and "Open <session>" opens the session.
- Session stats: one line under the composer ("38k / 200k · $0.0123"), a tap opens the "Session stats" sheet (context, total cost, cache hit rate, unpriced turns, one row for each turn).

### Design choices as first asked (2026-11-17)

1. Where the knowledge view lives: A, a "Your knowledge" section on home (counts and a Chains row; recommended), or B, a tab bar (Sessions, Knowledge).
2. Chain rows on a 375 pt screen: A, the desktop columns, or B, two-line rows (name, then "41 props · 2026-11-10") with search and a sort menu (recommended).
3. Session cost and context: A, one line under the composer and a stats sheet (recommended, as the desktop), or B, in the header under the phase.
4. Graph pipeline cost and the runs in progress: A, a cost chip and run rows on the chain list (recommended), or B, Mac only.
5. Math in chain names: draw TeX as text in the list and as math in an opened chain, or math islands in each row (many WebViews in a long list).
6. The canvas graph: not in issue 08 (recommended: a later issue if the user wants it).

### Error states

| State                                                                           | Message and behavior                                                       |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1. The Mac is not reachable when the list loads                                 | The connection banner; the last loaded list stays, with "Not up to date".  |
| 2. The Mac refuses a graph route (403, an older fork build)                     | "Update LearnHarness on your Mac to see your knowledge."                   |
| 3. The snapshot or sources body is not valid                                    | "Your knowledge could not be loaded. Pull to try again." No raw text.      |
| 4. The graph is empty                                                           | "Start a session to begin learning." (the desktop text).                   |
| 5. A search finds nothing                                                       | "No matching chains."                                                      |
| 6. The sources call fails, the graph call works                                 | Group by session titles and file names (the desktop fallback); no folders. |
| 7. A source is missing (its chat is gone)                                       | The row shows "unlabeled" and sorts last.                                  |
| 8. No turn has a price                                                          | Cost shows "—", never "$0.0000".                                           |
| 9. The model's context limit is not known (`/api/models` fails or has no entry) | Show only the tokens ("38k").                                              |
| 10. No measured context (no usage yet, or a compaction marker last)             | Show "?" for the tokens.                                                   |
| 11. The costs or status call fails                                              | Hide the cost chip and the run rows; the list still shows.                 |
| 12. A node has no saved position (the Mac's settle did not finish)              | The desktop seed position; no error.                                       |
| 13. A search finds no node                                                      | "No matching nodes."                                                       |
| 14. A node has no session                                                       | "No sessions recorded." in the sheet.                                      |
| 15. The node's message is not in the session record                             | The session opens at its normal position.                                  |
| 16. A session in the node card is gone (deleted on the Mac)                     | The row shows "unlabeled" and opens nothing.                               |
| 17. The Mac has no saved positions at all (the pipeline never ran)              | The first node at the origin, the others on the desktop seed ring.         |

### Slices (plan, updated 2026-11-19 after the Graph tab mockups)

- **A. Fork: pure chain rows.** `done` (fork `d99dd16`: `src/core/chain-rows.ts` and the usage format helpers in `src/core`; `79f70b5`: `src/core/folder-order.ts`).
- **B. Phone data.** `done` (2026-11-19). `src/lib/knowledge.ts`: fetch and check the snapshot, the sources, the costs and the status; the chain view model from the fork's `chain-rows.ts`; the canvas model (positions from the ledger, the seed for missing ones, regions, edges, search). Golden test: the fork's golden data through `graphSnapshot` and the desktop code, against the phone model (same counts, order, labels, dates, positions).
  - Fork `refactor(core): move the graph view helpers and canvas geometry to src/core`: `src/core/graph-view-model.ts` (`isNodeVisible`, `seedMissingNodePositions`, `displayCostTotals`) and `src/core/graph-canvas-geometry.ts` (`CLUSTER_LIGHTNESS`, `LABELS_FADE_RATIO`, `labelAlpha`, `zoomRatioOf`, `fitTransform`, `arrowGeometry`, `pickNearest`, `isImpNodeId`). The components re-export the old names; `tests/graph-view-model.test.ts` pins this. Fork `npm test`: 5419 of 5424 pass (the 3 known upstream failures).
  - Phone `src/lib/graph-api.ts`: `readGraphSnapshot`, `readGraphCosts`, `readGraphStatus` and stricter source rows. A bad item is dropped; a bad body throws a `SessionApiError` with no status.
  - Phone `src/lib/knowledge.ts`: `loadKnowledge` (four reads at the same time; only the graph is required), `describeKnowledgeError`, `canvasModel` and `canvasPositions` (no layout on the phone), `canvasSearch` ("N of M nodes"), `nodeSheet` (the message id from the desktop `propositionSessionHref`), `chainList` (the desktop `buildChainRows` and `folderTree`, two-line rows).
  - Tests: `tests/knowledge.test.ts` (30, every error state of this slice), `tests/knowledge-golden.test.ts` (6): the helper `tests/helpers/fork-knowledge.mts` reads a copy of the golden data through the fork server code and runs the desktop code. The phone model gives the same bodies, positions (38 seeded nodes), 13 chain cases, 4 searches and 200 node cards.
- **C. Canvas.** `done` (closed 2026-12-02 for issue 24 part C; C1 done 2026-11-19; C2 done 2026-11-21; the iPhone frame rate is measured and fixed 2026-11-21, `fae0464`, PR #3; region labels option D done 2026-11-21, `ee1ff24`, PR #4; the search key rebuild fixed 2026-11-21, 183 to 24 ms, `35779ad`, PR #5). Plan: add `@shopify/react-native-skia` with `npx expo install` (D-016), rebuild the dev builds on both Simulators. `src/components/graph-canvas.tsx`: the draw layers, the camera (pan, pinch, double tap to fit), hit test, search, the node sheet, the open at the node's message. Performance check on the iPhone with the user's graph (frame rate during a pinch).
  - **C1 done (2026-11-19).** Fork `cc2b9ce` (pushed to `fork`): `refactor(core): move the canvas draw helpers to src/core`. The label and region label wrap, `clusterHue`, `edgeGlyphs`, `regionAnchors`, `regionSplat`, `boxBlurRound`, `blurRegionPixels`, the draw constants, `FIT_PADDING` and `ZOOM_EXTENT` are in `src/core/graph-canvas-geometry.ts`; the desktop renderer uses them. New `tests/graph-canvas-geometry.test.ts` (18). Fork `npm test`: 5437 of 5442 pass (the 3 known upstream failures).
  - Phone: `@shopify/react-native-skia` 2.14.0. `src/lib/graph-scene.ts` (pure): `CANVAS_SETTINGS` (the fork `DEFAULT_RENDER_SETTINGS`, checked by the golden test), `buildScene`, the camera worklets (`panCamera`, `pinchCamera`, `clampScale`, `nodeLabelOpacity`), `fitCamera`, `pickNode`, the region colors. `src/components/graph-canvas.tsx`: Skia draw of the desktop layers (the region splat on a CPU surface, blurred with the desktop code; edges; discs; the node labels as one picture; the selected node glow; the region labels at a constant screen size). Pan, pinch and double tap run on the UI thread (Reanimated shared values with `get()` and `set()`); a tap picks on the JS thread. `src/components/node-sheet.tsx`: the bottom sheet. `src/lib/use-knowledge.ts`: load on focus, `activity-changed` and `chats-changed`; an old read never replaces a new one. `graphTabView` in `knowledge.ts`. The Graph tab screen: search ("N of M nodes", "No matching nodes."), canvas, sheet, error states 1 to 4, 6, 11, 13 to 16. `Field` has a `search` option (no autocorrect). `TabScreen` has `scroll={false}`.
  - Tests: `tests/graph-scene.test.ts` (19), `tests/app-graph-tab.test.tsx` (11), 4 more in `knowledge.test.ts`, 1 more in `knowledge-golden.test.ts`. Jest cannot load Skia: `tests/setup/graph-canvas.ts` puts a stand-in canvas (one button for each node) in every test. Phone Jest: 790 of 790.
  - Simulator check (2026-11-19, golden data): the new dev build on the SE and the Pro Max (iOS 26.5); `e2e/tabs.yaml` passes on the SE (dark) and the Pro Max (light). By hand on the SE: pinch, pan, double tap to fit, node labels in and region labels out on zoom, a tap opens the sheet with the glow, close, search with 21 of 278 nodes and with no match. Screenshots: `perf/results/2026-11-19-graph-tab-se-dark.png`, `perf/results/2026-11-19-graph-tab-promax-light.png`.
  - Found and fixed in the check: the app root has no `GestureHandlerRootView` (the canvas brings its own); a worklet does not capture a default parameter value (`nodeLabelOpacity` takes the gate); Skia's default picture cull rect starts at (0, 0) and dropped the labels at negative positions; iOS autocorrect in the search field. Gotcha: the first build failed with `Sealable` missing (the Pods flavor mix, see issue 21); `rm -rf ios/Pods` and `pod install` fixed it.
  - **C2 done (2026-11-21, `4471458`, PR #2).** The session screen reads the `message` route param. `messageRow` in `src/lib/transcript-window.ts` finds the row of the message's first teacher text (the desktop anchor, fork `firstSourceTextParts`). The page window now has an end: `openWindow` draws one page from that row (the message at the top), `wantsLater` and `laterEnd` add one page of later rows near the bottom ("Loading later messages"), and `keepWindow` keeps the window when rows change. The transcript does not follow the end at a message (`createEndFollow({ atEnd: false })`). "↓ Latest" and a send from the composer go back to the last page. A message that is not in the record, or that has no teacher text, gives the normal open (state 15). D-014: only the drawn rows change; the record and what the phone sends do not.
  - Tests: 6 in `transcript-window.test.ts`, 1 in `end-follow.test.ts`, 5 in `app-session-window.test.tsx`. Found: the old page test called `fireEvent(…, "contentSizeChange")` with no `await`; the open `act()` scope left the next test with an empty screen (fixed). Phone Jest: 801 of 801.
  - Simulator check (golden data): the golden graph has no message links, so the new test Mac option `LH_E2E_LINK=1` links the node "Relational model (Information Principle)" to a teacher message in the middle of the golden teach session. New flow `e2e/graph-open-message.yaml` (`npm run e2e:graph-open`, in `e2e:suite`): it opens the node's route by a link (a canvas node has no element that Maestro can tap), checks the message text, then "↓ Latest". Passes on the SE (dark) and the Pro Max (light). Screenshots: `perf/results/2026-11-21-open-at-message-se-dark.png`, `perf/results/2026-11-21-open-at-message-promax-light.png`. The tap from the node sheet to the route is covered by `app-graph-tab.test.tsx`, not by a Simulator check.
  - Release build on the iPhone (2026-11-21, with Skia): the profile now expires 2026-11-28 17:08 UTC. Gotcha: Xcode reused the old cached profile (same expiry); move it out of `~/Library/Developer/Xcode/UserData/Provisioning Profiles` and build again to get a new 7-day profile.
  - **Frame rate on the iPhone (2026-11-21, `fae0464`, PR #3).** Measured with Instruments over the cable (no password; steps and numbers in `perf/results/2026-11-21-iphone-graph-pinch.md`). Before: about 62 fps while the graph moves, 21% of frames at 120 Hz. The cause: Skia filled the one stroked path of all edge shafts on the CPU at screen size on each frame (Ganesh `SoftwarePathRenderer`), and the discs and heads were one path each too. After: the shafts are separate lines with flat ends (GPU `drawStrokedLine`), the discs and heads are one picture of single shapes. About 107 fps, 95% of frames at 120 Hz, and no CPU path fill; the Skia draw time on the main thread is 72% less. Bugs found in the same check: the node labels did not fade (a picture ignores the group opacity), the graph jumped to the side when one pinch finger lifted (user report, `pinchStep`), and two pinch fingers could count as a double tap and fit the graph (user report, `tapAllowed`). Left: the node labels are the largest draw cost when zoomed in (new glyphs for each scale); some frames of 58 to 67 ms, not explained yet.
  - **Region labels (2026-11-21, `ee1ff24`, PR #4, user choice option D after four mockups).** At fit zoom on a 375 pt screen the desktop labels (14 pt, wrap 220 pt) overlapped. The phone now uses 11 pt and a wrap width of 140 pt (`PHONE_REGION_LABEL`; the desktop settings stay the same). `placeRegionLabels` runs on the UI thread on each frame: a label whose region center is in the canvas moves inside the canvas edge (8 pt), then, largest region first (visible members), a label that overlaps a shown label (4 pt clearance) is hidden. A hidden label shows again when a zoom makes space. Tests: 8 in `graph-scene.test.ts`. SE (dark) with the golden data: no overlap, and the label at the right edge is now complete (`perf/results/2026-11-21-region-labels-se-dark.png`).
  - **Scene rebuild on each search key (measured 2026-11-21).** Time Profiler on the iPhone, Release build, the user's graph (`perf/results/2026-11-21-iphone-graph-search.md`). Each key keeps the JS thread busy for 135 to 219 ms (median 183 ms, 43 keys). The main thread is not blocked. The frame types point to the region blur in JS (`blurRegionPixels`: Float32 writes and `Math.min`/`Math.max` are about a third of the samples). The bitmap has a fixed size (256 px), so the cost is almost the same for each key. A test build with the region tints off gives a median of 14 ms for each key (12 to 46 ms, 47 keys): the region bitmap is about 92% of the cost. Fix (user choice, option A): the phone blurs the region bitmap in Skia (C++, a Gaussian filter, `regionBlurSigma` with 2 tests) and not in JS. After: a median of 24 ms for each key (12 to 50 ms, 49 keys), 87% less. On the SE Simulator the canvas changed by 3 of 255 or less in each pixel. No debounce (it saves almost nothing at 24 ms). Phone Jest: 817 of 817.
- **D. Chains screen.** Search, sort, open and close a source and a chain, statements with math. Every error state above with a test.
  - **Mockups and choice (2026-11-21).** Mockups at 375 pt, light and dark: "Chains" next to the node search field (with the cost number under it), the list (the header "N chains · M nodes", search, a sort button "Name ↑" that opens a native menu Name / Props / Created, folder sections as the inset grouped cards of the Teach tab, two-line source rows "41 props · 2026-11-10", a notes source with a NOTES tag, "unlabeled" muted), and the states ("No matching chains.", the error with "Try again"). User choice **3C** (from 3A in place, 3B pushed screen and sheet, 3C): a tap on a source opens it in place and shows its chain lines (the desktop chips `A ∧ B ⟹ C`, TeX as text); a search opens the matching sources, as the desktop (`isSourceOpen` with `foldedForSearch`). A tap on a chain line opens a bottom sheet (as the node sheet): the chain line, the statements with math (`Markdown`), and "Open <session>". Why: the desktop search and overview stay, and only one chain draws math at a time (WebView count, issue 21). 3B lost the search overview; 3A could open many math WebViews and has three indent levels on the SE.
  - Plan: route `src/app/(tabs)/graph/chains.tsx` (the Graph tab Stack), the "Chains" button in the Graph tab controls row, `src/components/chain-sheet.tsx` (copy the `NodeSheet` frame), the list from `chainList()` in `src/lib/knowledge.ts` (`sources`, `folders` = the fork `folderTree` over `ChainSourceGroup`, `empty`, `header`), `nextChainSort` and `DEFAULT_CHAIN_SORT` from the fork `src/core/chain-rows.ts`, the chain line text from `formatChainLine` (fork `chains.ts`). The open session goes through the birth session of the chain (the source group `birth`); a notes source has no session (no button). Reuse the shelf card styles (`src/components/shelf.tsx`). Tests: the screen states 1 to 7 and 11, the sort, open and close a source, the sheet. Then a Maestro flow with the golden data on the SE (dark) and the Pro Max (light).
  - **State (2026-11-22, done: squash-merged as `7afeab3`, PR #6; CI passed).**
    - Screen `src/app/(tabs)/graph/chains.tsx`, pushed by "Chains" next to the node search field. The Graph tab layout holds one knowledge load for both screens (`src/lib/knowledge-context.tsx`), so the Chains screen shows the graph at once and a change on the Mac reads the graph one time.
    - Model in `src/lib/knowledge.ts`: `chainSections` (each top folder is one inset grouped card; a subfolder is a row that opens in place; the sources in no folder go last in "Unfiled"; with no folders, one card with no label), `ChainOpenState` with `isChainEntryOpen` and `toggleChainEntry` (the desktop `isSourceOpen` rule: a search opens all, a source closed during a search stays closed until the search changes), `chainLines`, `chainSheet`, `chainSortLabel`.
    - Sort: a native SwiftUI menu (`@expo/ui` `Menu`, `src/components/chain-sort-menu.tsx`); Jest uses a stand-in (`tests/setup/native-menu.ts`).
    - Chain line chips: `src/components/chain-line.tsx` (premises in the desktop order, ∧ between, ⟹ before the conclusion; VoiceOver reads `formatChainLine`).
    - Chain sheet: `src/components/chain-sheet.tsx`, on the new shared frame `src/components/bottom-sheet.tsx` (the node sheet uses it too). "Open <session>" opens the birth session at the conclusion's message (`nodeMessageId`); a notes or unlabeled source has no button.
    - Fixes found in the Simulator check: the sheet body did not scroll (the scroll view grew past the 60% sheet; now `flexShrink: 1`; this was also in the node sheet). A search that hides all folders showed an empty screen; the desktop shows "No matching chains." only with no folders, the phone now also shows it when no section is left.
    - Tests: 8 new model tests in `tests/knowledge.test.ts`, 14 screen tests in `tests/app-graph-chains.test.tsx` (entry, sections, open and close, search, sort, sheet and Open, states 1 to 7 and 11). Jest 839 of 839 in 4 of 6 full runs (see the flaky test below; format, lint and typecheck clean).
    - Maestro: `e2e/graph-chains.yaml` (`npm run e2e:graph-chains`, also in `e2e:suite`), test Mac `LH_E2E_GOLDEN=1 LH_E2E_SHELF=1 LH_E2E_LINK=1 LH_E2E_CHAIN_BIRTH=1`. The new option `LH_E2E_CHAIN_BIRTH=1` puts the link first, so the teach session is the birth of a chain (the golden graph has no chain born in a session that still exists). Passed on the SE (dark) and the Pro Max (light). The Pro Max had an old dev build with no Skia: the SE dev build was installed on it.
    - Flaky Jest test (found 2026-11-21, not from slice D; also seen on master): in about 1 full run of 4, a test in `tests/golden-transcript.test.tsx` passes its time limit. The golden session test took more than 5 s under load (now 20 s, `jest.setTimeout`). "tool-rendering regressions › draws each text as Markdown" takes 0.4 s alone but once passed 20 s in a full run. **Cause (found 2026-11-22, branch `fix/jest-markdown-flake`):** the WebView mock never sends a height, so each math island keeps its `Spinner`. Each `Spinner` sets its state every 80 ms with a real `setInterval`. The test keeps all 15 drawn texts mounted, so 28 spinners tick at the end. These updates come inside the `act` of `await render`. On a busy CPU, one pass of updates takes more than 80 ms, so `act` never finishes (a livelock). Proof: 2 ms of added work in each tick made the test take 16 s; 4 ms made it pass 60 s. The same loop in `tests/markdown.test.tsx` › "draws every teacher text" can hang too. A load harness (outside the repo: each real interval tick costs 4 ms of CPU) proves it on master: these 2 tests fail, and no other file has interval ticks. The slow first tests of the app screen files have no ticks, so their 20 s limits have a different cause. **Fix:** fake timers in these 2 tests (`golden-transcript` in `beforeEach`, `markdown` in the one test), so the spinners do not tick. The tests check what draws, not the timers. With the harness at 4 ms and 8 ms: 839 of 839 pass and no file ticks. Not chosen: Reduce Motion on in a global Jest setup. It also passes, but it moves the reveal fade in all files to the Reduce Motion path. Jest: 6 full runs in a row pass.
    - Flow notes: Maestro `scrollUntilVisible` moves the list behind a modal sheet, so the flow swipes inside the sheet. `hideKeyboard` is not reliable: the flow presses the Search key.
- **E. Session stats.** `done` (2026-11-23, merged as `d07ae13`, PR #9). The line and the sheet: `pricing` from the record, `measuredContextTokens`, the limit from `/api/models`; update after each turn and after a compaction. Golden test with the fork's recorded teach chat (25 turns, 1 compaction).
  - Slices E and F ran in parallel (slice F in its own worktree). The two PRs added lines at the same places in four files; slice E moved its lines, so both merge orders were clean. The combined code passed Jest 890 of 890, and CI passed for both PRs.
  - Mockup check shown 2026-11-23 (375 pt, light and dark; the user said "Yes, build it"): the line "36.9k / 128k · $0.0123" under the composer, the "Session stats" sheet, states 8, 9 and 10.
  - Fork `0a9bb9d` (pushed to `fork`): `src/core/session-stats.ts` `sessionStatsSummary` has the stats bar strings (the context label and limit, the honest cost, the cache hit rate, the plan names, one row for each turn). `components/stats-bar.tsx` uses it; the desktop output does not change (the stats bar tests pass, new test `tests/session-stats-core.test.ts`). The user's Mac does not need a new build for it.
  - Phone: `src/lib/session-stats.ts` wraps the fork summary and adds the error notes (`NO_PRICE`, `NO_LIMIT`, `NO_CONTEXT`), the body checks (`turnsOf`, `pricingOf`, `chatSettingsOf`) and the reads `readModelLimits` (`GET /api/models`) and `readStrongModel` (`GET /api/settings`). `readSession` and each record snapshot give `usage` (turns, pricing, model setting). `useSessionModel` reads the record again (adoption "none") when a turn ends and when a compaction ends (`useEndOfWork`). `useSessionStats` adds the limits and the strong slot. `src/components/session-stats.tsx`: the line (testID `session-stats`) and the sheet (`session-stats-sheet`, rows `stats-sheet-*`, turns `stats-turn-N`). The model is the session's own setting, else the strong slot, as the desktop model control.
  - Tests: `tests/session-stats.test.ts` (19, the model and the reads), `tests/app-session-stats.test.tsx` (10, the screen with the fake Mac: the line, the sheet, the update after a turn and after a compaction, states 8, 9 and 10, the strong slot), `tests/session-stats-golden.test.ts` (4): the golden teach chat through the fork server's real Pi pricing and the catalog, against the phone path (record read, reads, `SessionModel` context). Values: 36.9k, $0.0141, 81.9%, 25 rows; "? / 131.1k" right after the compaction. Jest 872 of 872.
  - Maestro: `e2e/session-stats.yaml` (`npm run e2e:session-stats`, in `e2e:suite`), test Mac `LH_E2E_GOLDEN=1`. The golden data has no provider key, so the line is "36.9k · $0.0141" with the state 9 note. Passed on the SE (dark) and the Pro Max (light).
  - Gotchas: the first flow on a newly booted Simulator can fail the pairing (the app reloads after the text is typed): run it again. A newly booted Simulator can need `MAESTRO_DRIVER_STARTUP_TIMEOUT=300000`. A failed flow once left its test Mac `next dev` running, and the next test Mac could not start ("Another next dev server is already running"): check its `LH_DATA_DIR` is a temp folder, then stop it. The Mac sends `record-changed` and then `compaction-changed` at the end of a compaction; a test compaction marker needs `details.firstKeptMessageId`.
- **F. Pipeline cost.** `done` (2026-11-23, merged as `d92fd30`, PR #8; branch `feat/08-f-pipeline-cost`, side session `local_7323e6ae` in the worktree `~/Development/learnharness-mobile-08f`). The cost number, the cost sheet and the run pills; refresh on the `activity-changed` event.
  - Mockup check (2026-11-23, user OK): the cost number under "Chains" at the right, the pills under it, the cost sheet in the shared bottom sheet (the stage tokens on a second line, so a row fits on the SE), and state 11 (no number, no pills, the graph shows).
  - Fork `7a23c03` (pushed to `fork`), `refactor(core): move the graph cost labels to src/core`: the private label helpers of `components/graph-view.tsx` (`graphUsageLabel`, the run cost, the tokens, the run age, the pill seconds) are now `src/core/graph-cost-format.ts`. The desktop output does not change; new test `tests/graph-cost-format.test.ts`. Fork `npm test`: 5444 of 5449 pass (the 3 known upstream failures).
  - Phone: `src/lib/pipeline-cost.ts` (`costNumber`, `costSheet`, `runPills`), `src/components/cost-sheet.tsx` (`CostNumber`, `CostSheet`), `src/components/run-pills.tsx` (the seconds count up once a second), the Graph tab controls. The phone computes no dollars: the labels are the fork code. As the desktop, the cost number shows only when the Mac has a recent run. State 11: a failed costs call hides the number and closes an open sheet; a failed status call hides the pills; the graph still shows, with no raw server text.
  - Tests: `tests/pipeline-cost.test.ts` (10), 7 new screen tests in `tests/app-graph-tab.test.tsx` (the number and the sheet, no recent run, the pills count up, refresh on `activity-changed`, state 11 three ways), a golden test in `tests/knowledge-golden.test.ts` (the number, the sheet header, the stage rows and the 8 recent runs equal the desktop panel values on the fork's golden data). Jest 857 of 857.
  - Maestro: `e2e/graph-cost.yaml` (`npm run e2e:graph-cost`, also in `e2e:suite`), test Mac `LH_E2E_GOLDEN=1 LH_E2E_RUN=1`. The new option `LH_E2E_RUN=1` starts one notes import and holds it in "extracting" (a slow scripted extractor), so the Graph tab shows one run pill; the test Mac aborts that import when it stops. Passed on the SE (dark) and the Pro Max (light).
  - Flow notes: Maestro reads a button by its VoiceOver label ("Graph costs, $0.02"), not by its text. On a Simulator that was just booted, the Maestro driver can time out ("Timed out while loading Accessibility"): set `MAESTRO_DRIVER_STARTUP_TIMEOUT=240000`.
- **G. Checks.** `done` (merged as `a4d29c7`, PR #12). `npm run test:integration` against the fork server on a copy of the golden data (the phone values equal the desktop helper values); a Maestro flow on both Simulators (Pro Max and SE); screenshots for the user; a Release build on the iPhone.
  - Plan (2026-11-23, not started; branch `feat/08-g-checks`): (1) a new integration test `tests/integration/graph-stats.test.ts` with the real fork server on a COPY of the golden data (as `scripts/e2e-mac.ts` with `LH_E2E_GOLDEN=1` does) through the HTTPS gateway: the phone's knowledge read (`src/lib/knowledge.ts`), the pipeline cost labels (`src/lib/pipeline-cost.ts`) and the session stats (`src/lib/session-stats.ts`, `readModelLimits`, `readStrongModel`, `usageOf`) against the desktop helpers on the same server bodies; today `tests/integration/session-flow.test.ts` covers only issue 03. (2) `sh scripts/e2e-suite.sh <udid> <outdir>` (all FLOWS) on the SE (dark) and the Pro Max (light); take the e2e lock. (3) Screenshots for the user. (4) A Release build on the iPhone (profile until 2026-11-28 17:08 UTC; do not edit files during it).
  - Warning: the fork's `next dev` runs only once for each fork folder ("Another next dev server is already running"). Do not run `test:integration` and a Maestro test Mac at the same time.
  - Done (2026-11-23, branch `feat/08-g-checks`):
    - `tests/integration/graph-stats.test.ts` (6 tests): the real fork server on a temp COPY of the golden data (`LH_DATA_DIR` set before the start), the HTTPS gateway and the phone's `pair()`. The phone reads (`loadKnowledge`, `listSessions`, `readSession`, `readModelLimits`, `readStrongModel`) get the same bodies as direct desktop requests. The chain rows, the canvas search, the cost number, the cost sheet, the run pills and the session stats equal the fork's desktop helpers on these bodies. Known golden values: `36.9k`, `81.9%`, 25 turns; the cost is `$0.0141` with pi-ai 1.4.0 and `$0.0266` with 1.5.2 (upstream v0.7.0), so the test checks only its format.
    - `tests/integration/fork-server.ts`: both integration tests start `next dev` with it. The fork's Next.js stops at a security notice about every second start, sometimes after its first answer. The helper waits 3 s, asks the server again, and starts it again (at most 3 times). Before the fix, every second run failed; after it, 4 runs in a row passed (10 of 10). `LH_INT_DEBUG=1` prints the gateway log.
    - Maestro, all 14 FLOWS: pass on the SE (dark) and the Pro Max (light). On the SE, `wide-content` and `practice` first failed at random steps (no turn to landscape, no next problem) after many flows on the same Simulator; after a Simulator restart both passed. On the Pro Max the first flow after the restart failed at the pairing (known) and passed again. Screenshots: `e2e/screenshots/slice-g/se` and `.../pm` (not in git).
    - Gotcha: when flows fail at random steps after many runs, restart the Simulator (`xcrun simctl shutdown`, then `boot`) before you look for a code bug.

## 20 Tab bar, Teach and Practice tabs, folders `done`

User request 2026-11-17 (screenshots of the "Hello Interview" app as the reference; keep our colors, no theme change now). Plan: `~/.claude/plans/twinkly-swinging-snowglobe.md`.

### Decisions (user, 2026-11-17, from mockups)

- A bottom tab bar with 3 tabs: **Teach**, **Practice**, **Graph**. No fourth tab. Settings is a gear at the top of each tab; usage goes in Settings.
- A tap on a session opens it full screen with no tab bar; back returns to the tab.
- Teach tab: a "Continue learning" card (the newest teach session, plan step "3 of 7", "Your turn" badge, Continue). Then the sessions grouped by the **desktop folders** (the Chains table folders from `GET /api/graph/sources`), and a "Not in a folder" group. The row number is the **concepts learned** (propositions whose birth session, `provenance[0].chatId`, is that session).
- Folders change from the phone with a **long press** (option A): on a session, "Move to folder…" (a sheet: the folders, Not in a folder, New folder…) and "Rename"; the "…" on a folder header gives Rename, New subfolder, Delete (only when empty).
- Practice tab: a "Continue practice" card, then the sessions **by time** (Today, This week, Earlier) with the problem count on each row. The desktop keeps practice sessions out of the folders.
- "+" in each tab header opens New session with the right kind.

### Decisions (user, 2026-11-17, from the issue 20 mockups)

- Mockups of six screens: the Teach tab, the long press menu on a session, the Move to folder sheet, the folder "…" menu, the Practice tab, the error and empty states.
- Teach tab order: the desktop order (fork `renderLevel` in `components/source-folder-tree.tsx`, default sort by name, `DEFAULT_CHAIN_SORT`): at each level, folders and sessions mix, sorted by name; subfolders indent. Sessions with no folder go in a separate "Not in a folder" group after all folders (the user kept this; the desktop mixes them with the top-level folders).
- The Graph tab shows the placeholder text "The graph comes in a later update." until issue 08. The tab bar keeps 3 tabs.
- The folder menu's Delete on a folder that is not empty is grey; a tap says "Move the sessions out first." On an empty folder it is red and asks before the delete.
- Move the fork's folder order (`renderLevel`, the sort and the visible folder filter) to the fork's `src/core` as pure code, so the phone imports it (as `src/core/chain-rows.ts`).
- Style (user, after the second mockups): the inset grouped style of the reference app, in our colors. A section label over each group (the folder name, or Today / This week / Earlier). The rows of a group sit in one rounded card (`panel` color, `line` border, radius 14, dividers). A row: the title (prose font, 15 pt), then the count ("12 concepts", "4 problems") and a chevron on the right; one line only, plus a small mono second line only when something waits ("A question waits", "A problem waits"). Rows at least 44 pt high. The active tab uses `accent` in light mode and `text` in dark mode.
- Subfolders: option A. Each subfolder is its own section, with the path in the label ("Databases › Postgres"), in the desktop order (depth first, by name). All sessions show on one screen (no folder screen). A folder with no sessions and no subfolders still shows its section with an empty-folder line, so its "…" menu stays reachable.

- Tab bar: the native iOS tab bar (`expo-router/native-tabs`, option A, user choice 2026-11-17 after a mockup of native and JS tabs). On iOS 26 it is the floating glass bar with system labels; only the active color is ours.

### Facts

- Slice A layout: `src/app/(tabs)/_layout.tsx` (`NativeTabs`, triggers `(teach)`, `practice`, `graph`). Each tab is a folder with its own Stack (`_layout.tsx`), because native tabs have no header. URLs: `/` is Teach, `/practice`, `/graph`. `session/[id]`, `new-session`, `settings` and `pair` stay in the root Stack, so they cover the tab bar. The shared header options are in `src/components/stack-options.ts`; the tab frame (status line, banner, gear, "+") is `src/components/tab-screen.tsx`.
- Native tabs mount all tabs at once (also in Jest). A query on the whole screen finds the status line three times: scope screen tests with `inTab()` and `headerButton()` from `tests/helpers/tabs.ts`. Each tab has `testID` `tab-teach`, `tab-practice` or `tab-graph`. The "+" keeps the old testIDs (`new-session` in Teach, `new-practice` in Practice). Maestro taps a tab by its label (`tapOn: "Practice"`).
- No native rebuild for native tabs: the dev build already has the tab views of react-native-screens 4.30.
- `GET /api/chats` gives `ChatListItem` (title, dates, kind, messageCount, phase, `pendingQuestion`, `pendingProblem`, busy, compacting). It has no problem count: load the practice records for the visible rows and cache by `updatedAt`.
- The folder route: `POST /api/graph/sources` with `OrganizationAction` (`create-folder`, `rename-folder`, `rename-source`, `move`, `delete-folder`; fork `src/core/source-organization.ts`). It changes only the folder list and the display names, never a session. The server checks the input (`SourceOrganizationInputError`, `canMoveFolder`, empty folder delete). `DELETE /api/graph/sources` deletes sources: it stays refused.
- Folder order in core (fork `79f70b5`, 2026-11-18): `src/core/folder-order.ts`, `folderTree({ groups, organization, query, sort, allSourceNodes })`. It gives `level(parentId)` (folders and sources mixed, sorted by the active column, then the name, then the id; no label last), `folderNodeIds`, `isFolderVisible`, `hasChildren`, `parentOf`, `isInFolder`. A source is `{ key, birth, label, nodeIds, newestCreatedAt }`: for the phone, `birth` is the chat id, `label` the session title, `nodeIds` the concepts born in it. Import the file directly (no barrel). It has a cycle guard. The desktop tree uses it; fork tests `tests/folder-order.test.ts`.
- The gateway refuses `POST /api/graph/sources` now. Opening it lowers a security floor: audit first (`docs/TRANSPORT-SECURITY.md`), one place for phone writes in `electron/phone-access.cjs` (a `PHONE_WRITES` table with a body guard: JSON, at most 4 KB, the 5 actions), fork tests.

### Slices

- A. `done` (2026-11-17). Tab shell: `(tabs)` group (`teach`, `practice`, `graph`), the root Stack keeps `session/[id]`, `new-session`, `settings`, `pair` over the tabs. Read the SDK 58 router docs first (native or JS tabs).
  - Checks: Jest 635 pass in band (new `tests/app-tabs.test.tsx`, 7 tests). `npm run e2e:open-long` passed on the Pro Max (golden test Mac); `npm run e2e:practice` passed on the SE on the second run. The first SE run failed late, after a dismissal: "Next problem" started no turn within 60 s. No code in that area changed; watch for it again.
- B. `done` (2026-11-18). Teach tab: `src/lib/teach-shelf.ts` (pure: `teachSections`, `conceptsBySession`, `continueSession`, `continueLine`, `continueBadge`, `rowNote`), `src/lib/graph-api.ts` (`readSourceDirectory`, `readPropositions`, body checks), `src/components/teach-shelf.tsx` (`useTeachShelf`, `ContinueCard`, `ShelfGroup`), `src/app/(tabs)/(teach)/index.tsx`.
  - Facts: the concept count is the propositions whose `provenance[0].chatId` is the session. The golden teach session has 0 concepts (the golden nodes come from sessions that are not in the fixture). A folder that holds only notes files shows the empty-folder line. A session in a missing folder (or a folder cycle) goes in "Not in a folder", so no session is lost. The tab shows "Loading…" until the folders load or fail, so sessions do not jump into the folders. Folders read again on `sources-changed`, concepts on `activity-changed` (one graph read at a time). The continue card reads the newest session's record for "step N of M"; the rows show no phase or time now (only a note when something waits).
  - Test data: `LH_E2E_GOLDEN=1 LH_E2E_SHELF=1 npm run e2e:mac` adds folders (Algebra, Databases, Databases/Postgres with the golden session, the empty Reading list) and 4 teach sessions through the desktop API. Flow `npm run e2e:teach-shelf`. A row is one button for Maestro: match it with a regex ("Eigenvalues, .\*"); on the SE, scroll before checking the lower rows.
  - Checks: Jest 654 pass in band; lint, typecheck, format clean. `e2e:teach-shelf` passed on the Pro Max (light) and the SE (dark). After the commit, on the Pro Max: `e2e:practice` passed on the second run (the first run lost the typed pairing text: the cold Metro bundle after `--clear` took 34 s and reloaded the app; the code was not used). `e2e:open-long` passed after a flow fix: it tapped the session title on the "Continue learning" card (plain text, not a button), so the flow now taps the row (`"test session, no probing.*concepts.*"`). Tip: fetch the iOS bundle once with curl before a Maestro run after `--clear`.
- C. `done` (2026-11-18). Practice tab: `src/lib/practice-shelf.ts` (pure), time groups, problem counts.
  - Decisions (user, 2026-11-18, from the slice C mockup): the row number is all problems in the session ("4 problems", "1 problem", "0 problems"; option A). The continue card is the newest practice session, with the line "Problem 4 · 3 done" and the badge ("A problem waits", "Your turn", "Working…"). The count comes from a new summary field in the fork's `GET /api/chats` (`problemCount`, and the done count for the card), not from a read of each record. Until the user's Mac runs a fork build with the field, the rows show no number. Time groups by `updatedAt` in the iPhone time zone: Today (since midnight), This week (the 6 days before today), Earlier.
  - Facts for the build (2026-11-18, read only, no edit yet): the fork builds the list in `src/store/chats.ts` `listChats()` (the summary map next to `pendingProblem: activeProblemOf(messages) !== null`); the type is `ChatSummary` in `src/core/contracts/chat.ts`; tests in `tests/chat-kind.test.ts`. A problem counts only through a clean result (`cleanToolCallIds` and `practiceProblemForCall` in `src/core/native-messages.ts`: the `problem` tool or a plugin problem). Plan: one new field `problemCount` (clean poses, the same rule as `activeProblemCallOf`); the phone computes done = `problemCount` − 1 when `pendingProblem`, else `problemCount`, so no second field. The phone treats a missing field as "no number" (an older fork build).
  - Build (2026-11-18): fork `e725d12` (pushed to `fork`): `problemCountOf` in `src/core/native-messages.ts`, `problemCount` in `ChatSummary` and `listChats()`, tests in `tests/chat-kind.test.ts`, the plugin API reference regenerated. Phone: `src/lib/practice-shelf.ts` (pure: `timeGroupOf`, `practiceGroups`, `problemCount`, `doneCount`, `problemLabel`, `practiceLine`, `practiceBadge`), `src/components/shelf.tsx` (the continue card and the section parts, now shared by both tabs), `src/app/(tabs)/practice/index.tsx`. The old flat `SessionList` row, `sessionMarks` and `src/lib/time-ago.ts` are removed (no user left). The card line: "Problem 4 · 3 done" while a problem waits, "Practice · 3 done" between problems, "Practice" with no problem or no count.
  - Practice tab error states: the chats call fails (the banner from `describeError`, no raw text); no practice sessions ("Start a practice session to begin."); an older fork build with no `problemCount` (no numbers on the rows, the card line "Practice"). Each has a test in `tests/app-practice-tab.test.tsx`.
  - Test data: `LH_E2E_GOLDEN=1 LH_E2E_PRACTICE_SHELF=1 npm run e2e:mac` adds 2 copies of the golden practice session: "Linear recurrences" (today, the first problem waits) and "Bayes rule practice" (3 days ago, 2 problems); the golden one (2 problems) is in Earlier. Flow `npm run e2e:practice-shelf`.
  - Checks: Jest 663 pass in band (new `tests/practice-shelf.test.ts` and `tests/app-practice-tab.test.tsx`); lint, typecheck, format clean. Fork: `tests/chat-kind.test.ts` and `tests/plugin-api-reference.test.ts` pass; the full fork suite has only the 3 known upstream failures. `e2e:practice-shelf` passed on the Pro Max (light) and the SE (dark). The first SE run failed: the tab tap right after the pairing did not change the tab. The flow now waits for "CONTINUE LEARNING" and taps again if the tab did not change (one tap was enough on the second run). The user's Mac shows no numbers until it runs a fork build with `e725d12`.
  - CI: phone `9594eb0` passed. Fork `e725d12`: the first run failed in the upstream test `tests/notes-import-route.test.ts` ("out-of-order completion remains supported": a 25 ms timer on a busy runner; it passes 3 of 3 times on this Mac, and the code is not ours). The rerun passed the tests, lint and typecheck. The mac-arm64 job waits for a GitHub runner (capacity, not code).
- D. Folder changes: fork gateway write (audit, guard, tests, push to `fork`), phone long press menu, Move sheet, folder menu, refresh on `sources-changed`.
  - Audit and decision (2026-11-18): `docs/TRANSPORT-SECURITY.md` "Gateway writes", D-015. The user approved the guards with the 500-folder limit, and the mockups (long press menu, Move sheet, folder menu, error states 5 and 7).
  - Fork (`bd6525c`, `251fde8`, pushed to `fork`): `PHONE_WRITES` in `electron/phone-access.cjs` is the only place for phone writes with a body. `POST /api/graph/sources`: JSON only (415), at most 4 KB, declared or real (413), the 5 actions with their exact keys, ids and names at most 200 characters on one line (400), a new folder refused at 500 folders (409, `code: "folder-limit"`). The gateway sends the checked body, not the phone's stream. The checked writes run one at a time (the limit check to the end of the answer, at most 30 s), a body must arrive in 10 s, and the gateway checks again that the phone is still paired (two findings of the automatic security review). `DELETE /api/graph/sources` stays refused. Tests: `tests/phone-access.test.ts` (37 pass) and one real-server test in `tests/integration/phone-gateway-server.test.ts` (10 pass). Full fork suite: only the 3 known upstream failures.
  - Phone: `src/lib/folder-actions.ts` (pure: `folderChoices`, `folderOfSession`, `canDeleteFolder` with the desktop's `folderIsEmpty`, `checkName`, `describeFolderError`), `changeFolders` in `src/lib/graph-api.ts`, `src/components/folder-menus.tsx` (`MenuSheet`, `MoveSheet`, `askName` with the iOS prompt, `useFolderActions`), long press and the "…" button in `src/components/shelf.tsx`, the wiring in `src/app/(tabs)/(teach)/index.tsx`. A good answer shows the new folders at once (`useTeachShelf().apply`); `sources-changed` also reads them again. A chosen menu item runs in the modal's `onDismiss`, because iOS cannot show a sheet or a prompt while a modal still closes. No folder changes while the folders are not loaded.
  - Tests: `tests/folder-actions.test.ts` (11), `tests/app-teach-folders.test.tsx` (9: move, new folder from the Move sheet, rename a session, rename a folder and add a subfolder, delete an empty folder after a confirm and the grey Delete, error states 5, 6 and 7, a bad name, no menus without folders). The fake Mac uses the desktop's own folder rules. Jest 719 pass.
  - Simulator check (2026-11-18, dev build, `LH_E2E_GOLDEN=1 LH_E2E_SHELF=1 npm run e2e:mac`, flow `npm run e2e:teach-folders`): passed on the Pro Max (light) and the SE (dark). The flow moves "Bayes rule" into the empty "Reading list" from the long press menu and the Move sheet, adds the subfolder "Algebra › Matrices" from the folder menu, and deletes it after the confirm. Each change goes through the real gateway checks of the test Mac. The screenshots match the mockups (the grey Delete on a folder with sessions, the red Delete in the confirm).
  - Two fixes from the Simulator check: the menu backdrop was one accessible button, so VoiceOver and Maestro did not see the menu items (the backdrop is now its own layer behind the menu). The icons added their names to the row labels ("move, Move to folder…"); each menu row and Move row now has a plain label.
  - Tip: the test Mac makes one pairing code for each start. Start it again before each flow run.
- E. `done` (2026-11-19). Checks: all Maestro flows on both Simulators after the tabs, screenshots light and dark.
  - New runner `npm run e2e:suite -- <udid> <output dir> [flow ...]` (`scripts/e2e-suite.sh`): it starts a new test Mac with the right options for each flow, runs the flow, and writes `summary.txt`. It tries the test Mac start again, at most 3 times (next dev stops at its notice on about every second start), and stops a flow after `FLOW_LIMIT` seconds (default 600; Maestro hung once for 2 hours after "Request for viewHierarchy failed"). The flow `dictation` (`e2e/dictation-suite.yaml`, both dictation flows on one test Mac) runs only by name, with Metro started with `EXPO_PUBLIC_LH_E2E_DICTATION_TEXT`.
  - New flow `e2e/tabs.yaml` (`npm run e2e:tabs`): Teach, Practice and Graph, the gear opens Settings over the tab bar, back returns to Graph, and Teach keeps its list. One screenshot of each.
  - Flow fix: `first-turn.yaml` scrolls up to the answered card ("CORRECT"); on the SE, the teacher's reply pushes it off the top.
  - Results (screenshots in `e2e/screenshots/slice-e/promax` and `.../se`, not in git): first-turn, teach-cycle, rich-lesson, wide-content, practice, open-long, teach-shelf, teach-folders, practice-shelf, tabs and dictation all pass on the Pro Max (light) and the SE (dark). Flakes seen, none from the app: the Maestro driver hang (SE practice; the rerun passed) and the lost pairing text (Pro Max first-turn; the rerun passed).

### Error states

| State                                                                                   | Message and behavior                                                                            |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 1. The sources call fails                                                               | All sessions under "Not in a folder"; a quiet note "Folders could not be loaded."               |
| 2. The graph call fails                                                                 | No numbers on the rows.                                                                         |
| 3. The chats call fails                                                                 | The connection banner or "Your sessions could not be loaded. Pull to try again."                |
| 4. A tab is empty                                                                       | "Start a session to begin learning." and the "+" button.                                        |
| 5. The Mac refuses the folder route (older fork build)                                  | "Update LearnHarness on your Mac to change folders."                                            |
| 6. The Mac refuses a folder change (400: bad name, a cycle, a folder that is not empty) | The server's case as a message from `describeError` (never raw text). The list stays as it was. |
| 7. The network fails during a folder change                                             | "Not saved. Check the connection to your Mac." The list stays as it was.                        |

## 21 Performance: session open, WebView leak, local timing marks `todo`

User decision 2026-11-18: add this issue after the walkthrough numbers. The app is local and single user, so it gets no cloud dashboards and no alerts. It gets local timing marks, a developer panel, MetricKit, and performance budgets in the tests. Source: `docs/reviews/2026-11-18-e2e-walkthrough.md` (dev build, Simulators, golden data).

### Facts (walkthrough 2026-11-18)

- A large session open (golden teach session, 360 KB, 95 messages) takes 8.2–9.1 s on the Pro Max and about 12 s on the SE. About 83% is JS work with a frozen screen (6.7–6.9 s: the mount of the whole transcript, the reveal slots, `projectView`). The Mac route takes 47–88 ms; the fetch is at most about 0.5 s.
- Thus a prefetch of the newest N records saves little on the test rig. Check again in a Release build on the iPhone (faster JS, slower network) before a decision.
- WebView leak: each open of the golden session starts about 29 `com.apple.WebKit.WebContent` processes that do not end when the session closes (102 after 3–4 opens, gone only when the app quits). iOS can stop the app for memory.
- The reveal gate cost grows with the square of the block count (Node: 300 blocks 18 ms, 1000 blocks 170 ms).
- The `Spinner` runs on a JS `setInterval`, so it stops while the JS thread is busy (up to 7 s).
- The Teach tab reads the whole graph (429 KB) and the newest record on each focus.
- Graph canvas (moved from issue 08 slice C, 2026-12-02): when zoomed in, the node labels are the largest draw cost (new glyphs for each scale), and some frames of 58 to 67 ms are not explained (`perf/results/2026-11-21-iphone-graph-pinch.md`).

### Slices (plan, order by impact)

- A. Timing marks: tap, record fetched, record parsed, first transcript commit, reveal idle, follow at end; the island count for each session. A small ring buffer, shown in the developer section of Settings. Measure the Release build on the iPhone. This gives the baseline for B to E.

### Slice A state (2026-11-18, built; the iPhone baseline is not measured yet)

- User decisions (2026-11-18, after the panel mockup): the panel as in the mockup; start with the five phases; add the sub-phases of the transcript draw (`projectView`, `transcriptRows`, `revealPlan`, the React commit) only after the first profile. The panel says which phase is slow. A profiler (Hermes sampling profiler, React Profiler, Instruments) says which function.
- `src/lib/perf-marks.ts` (pure): one trace for each open; the marks `fetched`, `parsed`, `drawn`, `idle`, `atEnd` (ms from the tap); the five phases (Fetch, Parse, First transcript draw, Reveal to idle, Scroll to the end); the longest frame gap (the JS thread was busy); the islands started; a ring buffer of 50 opens; median and p95 (nearest rank) of the opens that reached the end; the outcomes `end`, `left`, `timeout` (60 s). Each open keeps the build: type, commit (`app.config.ts` puts `git rev-parse --short HEAD`, with `-dirty`, in `extra.commit`), device, OS.
- `src/lib/perf.ts`: the one store with `performance.now()`, `requestAnimationFrame`, and the file `Documents/perf-opens.json` (new dependency `expo-file-system`, an Expo SDK module).
- Mark points: `openSession` in `src/components/shelf.tsx` (the tap); `readSession` `onResponse` (fetched); `useSessionRecord` (parsed); the first effect of `SessionBody` (drawn); `RevealProvider` `onIdle` (idle); the first scroll, size or layout event at the end after the idle (atEnd). A screen that no tap opened (a new session) starts its open at mount (`from: "mount"`). `WebIsland` counts its mounts.
- Fix found by the test: `RevealProvider` never called `onIdle` for a transcript with no block (only a learner message), so the opening of the end follow did not end either. It now checks once after the first render.
- The panel: `src/components/perf-panel.tsx`, "Developer: performance" in Settings (where the developer section shows). The summary uses only the opens of the last open's build. "Island WebViews mounted now" counts mounted island components; the leaked WebKit processes of slice B are processes, so the slice B check also counts `com.apple.WebKit.WebContent` processes.
- Tools: `npm run e2e:perf-open` (`e2e/perf-open.yaml`: the fixed scenario, the golden session opened 5 times from its row), `npm run perf:collect` (the Simulator file, or `--file` for a shared iPhone file, into `perf/results/<commit>-<type>-<device>.json`), `npm run perf:chart` (`perf/chart.html`, a stacked bar of the median phases for each build, with the p95; publish it as an artifact page).
- Simulator check (2026-11-18, dev build of `941c873` plus this change, Pro Max Simulator, `LH_E2E_GOLDEN=1 LH_E2E_MATH=1`, `npm run e2e:perf-open`): all 5 opens reached the end; total median 10.69 s, p95 12.21 s; Fetch 0.15 s, Parse 0.21 s, First transcript draw 4.54 s, Reveal to idle 4.48 s, Scroll to the end 1.24 s; longest frozen frame median 5.79 s; 77 to 89 islands started per open. A dev build on the Simulator is not the baseline (measurement rule 1): the baseline is a Release build on the iPhone. The panel showed as in the mockup.
- Slice B evidence from the same run: after the 5 opens, "Island WebViews mounted now" was 0, but the Simulator had 291 `com.apple.WebKit.WebContent` processes. The components unmount; the WebKit processes stay.
- **iPhone baseline (2026-11-18, Release build of `98a44fd`, iPhone 13 Pro Max, iOS 26.5.2, the user's real sessions):** `perf/results/98a44fd-release-iPhone-13-Pro-Max.json`, chart `npm run perf:chart -- --all` (artifact page https://claude.ai/artifact/6GydcJHK7JrRkXXRzXouDg). The phases of each open, in s (fetch, parse, draw, reveal, end; total):
  - Short session (22 messages), 3 of 3 reached the end: total 0.48 to 0.57 s; 0 islands; longest frozen frame 0.08 to 0.12 s. No problem.
  - Medium session (240 messages), 1 of 1: 0.22, 0.21, 4.33, 1.77, 3.88; total 10.41 s; frozen 6.2 s; 5 islands.
  - Longest session (407 messages, 184 concepts), only 1 of 3 reached the end: 0.15, 0.54, 6.66, 27.28, 13.15; total 47.77 s; frozen 15.2 s; 542 islands. The other 2 opens hit the 60 s timeout (draw marks at 15.3 s and 12.3 s; frozen 16.9 s and 20.9 s; 508 and 518 islands). The user had to close the app: the screen froze and did not load.
  - Conclusion: the fetch is never the problem (0.1 to 1.3 s). The draw of the whole transcript and the reveal of all islands take the time, and they grow with the session size. This confirms slice D (draw only the end first, older rows on scroll up, islands only near the screen) as the main fix; slice B (the WebKit leak) adds to the freeze. The user asked for this paged load (2026-11-18).
  - The install did not make a new profile: the app on the iPhone stops opening on 2026-11-23 03:23 UTC.
  - `perf-chart.ts` has a new `--all` option: one row for each build and session, with "reached the end" as "n of total".
- Gotcha (build): a Release build and a Debug build share `ios/Pods`, and the prebuilt React core, Hermes and Expo modules switch their flavor in place (`.last_build_configuration` markers). After the Mac restarted during a build, the markers said Debug but some files were Release: the link failed (`Sealable::ensureUnsealed` missing), then the app crashed at launch (`CDPDebugAPI` missing, then a `Props` layout crash in `ExpoModulesCore`). Fix: `rm -rf ios/Pods`, `pod install` (with `LANG=en_US.UTF-8`), then build. Also: `expo-file-system` was already in the app as a dependency of `expo`; the new direct dependency changes no native code.
- Tests: `tests/perf-marks.test.ts` (17), `tests/app-perf.test.tsx` (a row tap records all five marks in order; the panel and Clear). `tests/app-pairing.test.tsx` now has the 20 s timeout of the other app tests (its first test timed out at 5 s under full-suite load; it takes about 2 s alone, with and without this change).

### Slice D state (2026-11-18, built; the iPhone check is not done yet)

- User decisions (2026-11-18, after the mockups, D-014): open at the end in the first frame, with no scroll motion and no top-to-bottom reveal; near the top the next page of older rows loads by itself (mockup 2A); a formula or chart starts its WebView only near the screen and closes when far. Rule: the paged draw must not change the model's use of the session (the phone sends only `{ chatId, input }`; the record stays whole in `SessionModel`).
- `src/lib/transcript-window.ts`: `PAGE_ROWS` (30), `firstStart`, `earlierStart`, `keepStart`, `wantsEarlier` (within one screen of the top). The session screen draws `rows.slice(start)`; `EarlierLine` ("Loading earlier messages", testID `earlier-rows`) is child 0 of the scroll content, and `maintainVisibleContentPosition={{ minIndexForVisible: 1 }}` keeps the visible row in place when a page comes in above it. One page at a time: the next page waits for the next content size change.
- `Transcript` (`start` prop) renders its rows as direct children of the scroll content (no wrapper view), with slot keys from the row's place in the whole record. The content has no `gap`; the lines and the dock under the transcript are in one `tail` view. Tests use `transcript-scroll`, not `transcript`.
- The reveal gate has `hold: false` (`RevealProvider hold={false}` in the session screen): every block shows at once; the gate only reports when the blocks are drawn (the `idle` mark and the end of the opening). Each block has its own 1.5 s limit, and the limits run at the same time (the first try ran them one after the other: "Reveal to idle" grew to 8.4 s).
- `createIslandViewport({ waiting: true })`: the islands measure their place only after the frame of the jump to the end (`requestAnimationFrame(viewport.start)` after the first `scrollToEnd`). Without it, the islands at the top of the page window counted as near in the first frame (47 to 52 islands for each open). The opening scrolls with `animated: false`.
- Simulator check (2026-11-18, dev build, Pro Max, `LH_E2E_GOLDEN=1 LH_E2E_MATH=1`, `e2e:perf-open`): 5 of 5 reached the end; total median 5.08 s (slice A: 10.69 s), draw 2.02 s (4.54 s), reveal 2.75 s (4.48 s), longest frozen frame 4.38 s (5.79 s), 3 to 11 islands for each open (77 to 89), 0 WebKit processes after the 5 opens with the app still open (slice A: 291; the 291 ended when the app stopped). `e2e:open-long` passed. A dev build is not the baseline: the label of these opens is the old `941c873-dirty`, because a dev build keeps the commit of its native build.
- Known trade-off: older rows show the quiet formula box first, and the formula draws when it comes near. The box has the size of the TeX source, so the text near it moves a little when the formula draws. Before, the held reveal drew every formula of the session during the open (the freeze).
- Tests: `tests/transcript-window.test.ts`, `tests/app-session-window.test.tsx` (the last page first, a page near the top, then the rest), `tests/reveal-gate.test.ts` (hold off, limits at the same time), `tests/islands.test.tsx` (a waiting viewport). Jest 693 pass.
- **iPhone check (2026-11-18, Release `6099033`, iPhone 13 Pro Max, `perf/results/6099033-release-iPhone-13-Pro-Max.json`):** the longest session (407 messages) reached the end in 5 of 5 opens (baseline: 1 of 3). Total 4.67 to 5.08 s, median 4.81 s (baseline 47.77 s, and 2 timeouts at 60 s). Phases (median): fetch 0.21 s, parse 0.45 s, draw 1.97 s, reveal 2.10 s, end 0 ms. Longest frozen frame 4.1 to 4.3 s (baseline 15 to 21 s). 7 to 9 islands for each open (baseline 508 to 542). The medium session was not opened again. Chart: https://claude.ai/artifact/6GydcJHK7JrRkXXRzXouDg.
- Still slow: the JS thread is busy for about 4 s in one frame (the draw of 30 rows, 2 s, and the island start, 2 s). The draw time is the same as on the Simulator dev build, so it is probably work over the whole record, not the 30 rows (for example `transcriptRows` and `phaseAt3Lh` over all 407 messages, or the Markdown of the 30 rows). Next: a Hermes profile of one open of this session (now the profile measures the code that stays), then fix the top cost and measure again. Then decide on slice B: count the WebKit processes on the iPhone (Instruments), because the Simulator count is now 0.
- **Hermes profile (2026-11-18, `b92e2a7`, Pro Max Simulator, dev client, golden session with `LH_E2E_MATH=1`, 3 opens):** the 3 long frozen stretches are 4.3, 3.7 and 3.4 s. Of the 14.5 s busy time in the stretches over 0.5 s:

  - `transcriptRows` over the whole record (`SessionBody`): 4.4 s, about 1.5 s for each open. Nearly all of it is `teacherText` → `repairMathForDisplay` (fork `src/core/math-delims.ts`), which runs the micromark parser 3 times for each teacher text (`recoverDocumentLayout`, `mapMathContent`, `transformMathDelimiters` through `readContentSpans`). It runs for all 407 messages, but the screen draws only 30 rows.
  - `MarkdownTree` (the 30 drawn rows): 2.1 s, of which `parseMarkdown` 1.2 s (a 4th parse of the same text).
  - The plan graph layout (dagre) 0.4 s, the reveal gate 0.3 s, `renderTex` 0.15 s. The rest is React commit and native view creation (`completeRoot`, `createNode`, `createTask`).
  - Caveat: the bundle had `dev=true` (the dev client ignored `--no-dev`), so React dev checks add some time. The order of the costs is clear.
  - **Fix (`b26e8bd`, user decision 2026-11-18):** text and reasoning rows keep the stored text, and the drawn row repairs it (`teacherText` in `components/transcript.tsx`). `teacherText` keeps a cache of 1000 repaired texts (the oldest use goes first), so a redraw, a new page or a second open does not repeat the repair. Question rows and answer cards still repair when the rows are built (about 0.1 s for each open), now through the cache. The record and the phone's request do not change (D-014). Profile after the fix, same 3 opens: `transcriptRows` 4.4 s to 0.36 s; busy time in the long stretches 14.5 s to 8.5 s; longest stretch 4.3 s to 3.1 s (the first open; the cache makes the next opens shorter, 2.2 and 1.3 s). Left: `MarkdownTree` 1.4 s (a 4th parse of each drawn text) and React commit. A later fix can parse each text one time, but that code is shared with the desktop (fork `src/core`).
  - **iPhone check of the fix (2026-11-18, Release `fdb5370` = the code of `b26e8bd`, `perf/results/fdb5370-release-iPhone-13-Pro-Max.json`):** the longest session (407 messages), 5 of 5 reached the end. Total 3.47 to 4.72 s, median 3.87 s (`6099033`: 4.81 s). Draw median 0.80 s (1.97 s). Reveal median 2.27 s (2.10 s). Longest frozen frame median 3.30 s (4.12 s). 7 to 9 islands. The medium session (240 messages, 1 open): 4.31 s (`98a44fd`: 10.41 s), draw 1.77 s, reveal 2.16 s, frozen 4.19 s, **0 islands**.
  - What is left: "Reveal to idle" is about 2.1 s also with 0 islands, so it is not the island WebViews. It is probably the React commit and the native layout of the 30 drawn rows before each slot reports its size (the profile shows `completeRoot`, `createNode`, `createTask` and `MarkdownTree`). User decision (2026-11-18): slice B first. Later: profile one open of the medium session (no islands) to split this time, then decide between fewer rows in the first page, a cheaper Markdown draw (one parse for each text) and a lighter view tree for each row.
  - How to record: the debugger proxy of Metro (`/json/list`, then CDP `Profiler.start` and `Profiler.stop` over its WebSocket, with the origin `http://127.0.0.1:8081` and a browser user agent; other values close the socket). Map the frames with the bundle's `.map` from Metro.

- B. Fix the WebView leak: an island WebView ends when its slot unmounts or goes far. An E2E check of the WebKit process count after a session closes.
  - **iPhone count (2026-11-18, Release `fdb5370`, `perf/results/2026-11-18-iphone-webkit-count.log`):** `xcrun devicectl device info processes --device <id> --json-output <file>` lists the iPhone processes over the network (no Instruments). The script counted `com.apple.WebKit.WebContent` every 5 s. The user opened the longest session 3 times, scrolled up through about half of it each time, went back to the list, then quit the app.
    - Before the app started: 1 to 2 (other apps).
    - During the scroll up: peaks of 61, 51 and 48. The count falls again in 5 to 30 s (to 4, 6 and 11), so the processes end when the islands unmount. The old leak (about 29 processes for each open that never end) is gone.
    - On the session list for 60 s after the 3rd open: 11, with no change. After the quit: 1.
    - Open points: the peak of about 50 to 60 processes during a scroll, and the 10 processes that stay on the list (this can be a WebKit process cache or a slow growth; 3 opens do not show which).
  - **Pick up later (user decision 2026-11-18: park slice B, go on with other issues, come back to it):**
    1. A longer count: 6 open-and-back cycles of the longest session with no long scroll, then 2 minutes on the list. Use the poll script below. If the count stays near 10, it is a cache: close the leak finding. If it grows with each open, find the island that does not end and fix it, with a test.
    2. Then decide whether to limit the number of islands that mount at the same time during a scroll (the peak of about 60 processes).
    3. Then profile one open of the medium session to split the 2.1 s reveal (see "Slice D state").
    - Poll script: every 5 s, run `xcrun devicectl device info processes --device <device id> --json-output <file> -q`, then count the `executable` values that contain `WebKit.WebContent` in `result.runningProcesses`. The JSON gives no owner app, so subtract the count before the app starts (1 to 2).
- C. Spinner on the UI thread (native driver or `ActivityIndicator`).
- D. Do not mount the whole transcript at once: a virtualized list from the end, or the last rows first and older rows in idle chunks. Make the reveal gate cheaper (ordered insert, notify only changed slots). Absorbs the bug "Choppy load of a large session". Show the title and phase from the list item at once.
- E. Prefetch, only if A shows that the fetch matters on the iPhone: first keep the record that the continue card read and give it to the session screen.
- F. MetricKit (launch time, hangs) through a small native module; performance budgets in Jest (for example the number of islands that start at once).

Other walkthrough findings go to the issue of their screen: the native network error text is not mapped in `describeError` and a failed send does not call `monitor.check()`; the refresh spinner shows on each tab focus; small rough edges (empty session hint, plan sheet close tap, SE placeholder wraps, "Forget this Mac" blank second, "+" field focus).

## 22 Rebrand: LearnHarness to OrbiTutor `todo`

User request 2026-11-23: after the current work, rename the app from LearnHarness to LearnLoop, with a new color scheme and a new logo. Do not start before issue 08 is done.

Style references from the user (for style only; the logo and colors must be our own, not a copy):

- Hello Interview: the color scheme and the logo style (the same app is the reference for issue 20).
- Scale: the logo style.
- The current LearnHarness logo style ("pretty cool"): keep what works.

Facts to remember:

- The fork and upstream are AGPL-3.0-only, and so is the phone repo. A rename is permitted, but the license and the copyright notices stay, and the source stays open.
- The bundle id `dev.local.learnharnessmobile` and the scheme `learnharnessmobile` are in `app.json`. A new bundle id makes a new app on the iPhone: the user pairs again, and the old app stays until the user deletes it.
- The desktop fork follows upstream LearnHarness (`docs/UPSTREAM-SYNC.md`). A rename in the fork makes each upstream merge conflict in many files.

Decisions (user, 2026-11-23). Plan: `~/.claude/plans/curried-baking-mountain.md`.

1. Scope: everything, in both repos, code names too (the user: "this has to be kept open source").
2. Timing: after issue 08 (slices E, F and G).
3. Colors: one new palette for both apps (the phone tokens and a new fork theme, made the default).
4. iPhone: a new bundle id and URL scheme. The user pairs again and deletes the old app.

Upstream sync (the user asked how to keep merges easy): the rename is a script (`scripts/rebrand.mjs` in the fork), not hand edits. For each upstream sync, run the script on the new upstream tag, commit it, and merge that commit. Both sides then have the same rename, so only real code changes can conflict. This comes from how a three-way merge works; phase A proves it with a dry run first. An allowlist keeps `LICENSE`, the copyright lines and the upstream URLs. A `--check` step in CI finds new old-name strings.

Risks with a guard each (details in the plan):

- The user's real data: the app name sets the `userData` folder. The first LearnLoop start COPIES the LearnHarness folder (never moves it) and keeps the old one. Back up with `ditto` before the install.
- Credential and keychain names: copy the old entries, keep them.
- The phone protocol (`x-learnharness-desktop`, the TLS name, the pairing check): rename all at once and raise the pairing protocol number.
- The tool bridge name and the tool namespace: the recorded golden chats must still load.
- Plugins: package names and the plugin API reference (rebuild it).
- The `../learnharness` paths in the phone repo, the GitHub repo names, the remotes, the claims file and the memory.

Name and phase A (user and side session `local_d7c35fba`, 2026-11-23). Report: `docs/reviews/2026-11-23-rebrand-proof.md`.

- The name is **OrbiTutor**. "LEARNLOOP" is a registered US trademark for educational software, so LearnLoop is rejected. Forms: `OrbiTutor` (display), `orbitutor` (code, packages), `ORBITUTOR` (constants). The new bundle id is `dev.local.orbitutormobile`. Read "LearnLoop" in the text above as "OrbiTutor".
- Upstream sync: method (b) above (codemod on the new tag, then merge) does NOT remove the name conflicts (12 files, one more than a plain merge). Use method (b2): a renamed upstream line made with `commit-tree`, and one fork `merge -s ours` of its first commit. See the report.
- Logo idea that the user likes: a leaf with a curved stem in orbit loops, green glow on a dark tile. The phase A files (vector logo, codemod prototype, merge simulation) are in the `orbitutor-brand/` folder of the main session's notes folder, not in a repo. Phase B makes our own vector version and checks it at 29 pt, at 16 px and on light backgrounds.
- Domains: the user registers all OrbiTutor domains together near the launch (at least `orbitutor.com` and `orbitutor.ai`). They were free on 2026-11-23.
  - User decision (2026-11-29): register only `orbitutor.com`, at Cloudflare Registrar. Defer `orbitutor.ai` (about 160 USD a year at Cloudflare). Both were still free on 2026-11-29 (WHOIS).
  - The user registered `orbitutor.com` at Cloudflare Registrar on 2026-11-29. The website Worker attaches it as a custom domain (`website/wrangler.jsonc`); the deploy steps are in `docs/WEBSITE.md`.
- Open: keep or change the upstream links in README, SECURITY and CONTRIBUTING (phase E). The phase E data migration must keep the old folder name (the `rebrand-keep` marker).

Phases (one branch and one PR each, from master):

- A. The dry run of the script on a throwaway clone (count the conflicts with and without it). A name check for "LearnLoop" (App Store, trademarks).
- B. Mockups: 3–4 logo directions and 2–3 palettes at 375 pt, light and dark, next to the references and on the desktop. WCAG AA contrast. The user chooses. `done` (2026-11-23): mockups `issue-22-phase-b-mockups.html` in the main session's notes folder. The user chose the palette A "Grove" and the full logo mark at all sizes (no separate small mark; the fork has no menu bar icon, so 16 px is only the website favicon). D-019.
- C. The palette (phone tokens, fork theme). `in review` (2026-11-23): phone `feat/22-c-palette` (`src/components/ui.tsx`, `tests/palette.test.ts`); fork `feat/22-c-palette` from `mobile/phone-access` (the `default` preset is now "OrbiTutor", the old palette is "Classic", a new "OrbiTutor Light", optional theme button colors). Every text pair passes WCAG AA. Not checked yet: Simulator screenshots (needs the e2e lock) and the fork window.
- D. The logo and icons (fork `build/icon*`, `components/lh-mark.tsx`; phone `assets/` icon and splash).
  - State (2026-11-30, side session, `in review`): phone branch `feat/22-d-icons`, fork branch `feat/22-d-icons`. Not merged.
  - Sources: `assets/brand/` (the app icon, the rounded logo, the mark, the one-color mark, and the two icon layers). `scripts/make-icons.mjs` makes every phone icon from them. The file names (`assets/learnharness.icon`) change in phase F.
  - The full mark at all sizes (phase B decision). The iOS 26 icon document has one group: the mark over the glow. `icon.png` is 1024 × 1024 with no alpha channel (issue 23 note), and `tests/icons.test.ts` checks it.
  - Fork: the same icon document in `build/icon.icon`, the rounded logo as `build/icon-flat.svg`, and `scripts/make-icons.mjs` now also writes `build/icon.icns` (16 to 1024). The sidebar mark (`components/lh-mark.tsx`) is the green OrbiTutor mark on every theme.
  - Checked: `actool` compiles the icon document; a new dev build on the iPhone SE Simulator (iOS 26.5) shows the icon on the home screen and the splash in light and dark; the sidebar mark in the desktop sandbox (`npm run desktop:sandbox`, fork PR #4). Not checked: the Pro Max, and a packaged Mac build (it is not installed, because it runs on the user's real data).
  - Known effect: iOS keeps a picture of the old launch screen (SplashBoard) and shows it for a moment before the new one, also after a reinstall. A restart of the device clears it. On the Simulator: delete the app's `Library/SplashBoard` folder and restart the Simulator.
- E. The rename in the fork (script, allowlist, data copy with tests, CI check, `docs/UPSTREAM-SYNC.md`).
  - Plan accepted by the user (2026-12-01): slices E0 to E4 in `issue-22-phase-e-plan.md` (main session notes folder). Mac app id `com.orbitutor.OrbiTutor`; keep the upstream links with a "fork of LearnHarness" line; turn off upstream's startup notices in the fork; the sign-in windows need a new sign-in after the data copy.
  - E0 (this repo, `feat/22-e0-server-name`): the phone maps the gateway text "The OrbiTutor server is not reachable." too, so a renamed Mac never shows raw server text. Merge E0 before the fork rename (E3).
- F. The rename in the phone (`app.json` name, slug, scheme, bundle id `dev.local.orbitutormobile`, texts, docs).
  - State (2026-12-01, side session `local_d7c35fba`, `in review`): branch `feat/22-f-rename`. The user chose option F-b: the bundle id `com.orbitutor.app` now (issue 23 D2), after the enrollment in the paid program. Name `OrbiTutor`, slug and scheme `orbitutor`, the permission texts, the user texts, the Maestro `appId`, the Swift log subsystem, `assets/orbitutor.icon`.
  - `ios.appleTeamId` is removed until the user gives the paid Team ID. A device build then stops with "Signing requires a development team". Forum reports say that a free team keeps a bundle id that it registers. `tests/app-identity.test.ts` refuses the free team id and finds old-name text in code.
  - Not renamed until phase G: the `package.json` name (release-please uses it in its branch name), the `../learnharness` paths, the repo URLs. The gateway text "The LearnHarness server is not reachable." stays in the map for a Mac that still runs LearnHarness.
  - A new bundle id is a new app on the iPhone: the user pairs again and deletes the old app (`docs/SETUP.md`). The phone keeps no changes of its own today, so no data is lost.
- B2. A one-page static website (logo, short description, downloads, GitHub repo, AGPL source notice) in the new palette, on a static host with HTTPS.
  - State (2026-11-24, side session, branch `claude/feat-22-b2-website-6f6af8`, not merged): the page is in `website/` (plain HTML and CSS, no scripts, light and dark, Grove palette). Research: `docs/reviews/2026-11-24-website-research.md`. Deploy notes: `docs/WEBSITE.md`. `tests/website.test.ts` checks the local links, the absence of external loads, the AGPL notice, the LearnHarness credit and WCAG AA for both modes.
  - User choices (2026-11-24): the mockup as shown; the logo with orbit rings in the hero now, real screenshots from the golden test data after phase D; the download cards link to the source and the setup guide ("Coming soon"); the proposed host is Cloudflare (nothing is deployed). Cloudflare tells new projects to use Workers, not Pages, so the site is an assets-only Worker (`website/wrangler.jsonc`, files in `website/public/`). The footer links to the author's page, which lists the other projects. Demo rules (screenshots and short clips from test data): `docs/WEBSITE.md`.
  - Open: the real download targets (a notarized Mac build, TestFlight or the App Store), the domain (`orbitutor.com`), the copyright holder name in the footer ("the OrbiTutor contributors" for now), and the repo links after phase G renames the repos.
- G. The GitHub repos and local folders; fix the remotes and paths. `done` (2026-12-03)
  - The GitHub repos are `cnovelles/orbitutor` (desktop fork) and `cnovelles/orbitutor-mobile` (this repo). The old URLs redirect. Never create a repo or a fork with an old name: that stops the redirects.
  - The names inside the repos: fork PR https://github.com/cnovelles/orbitutor/pull/18 and phone PR https://github.com/cnovelles/orbitutor-mobile/pull/39.
  - The local folders are `~/Development/orbitutor` and `~/Development/orbitutor-mobile`. A symlink with each old name stays, because older branches and open sessions use the old paths. Remove the symlinks when no branch or session uses them.
  - The default `git` on the Mac (2.21) has no `git worktree repair`. Use `/usr/bin/git`.
  - The package name is `orbitutor-mobile`, so release-please opened PR #40. It replaces #23 (closed).

## Choppy load of a large session (bug, 2026-11-17) `todo`

- The user's report (iPhone 13 Pro Max, Release build of `e1b060e`): the scroll is very choppy while a large session loads.
- Likely cause (not checked): a hidden block of the reveal has no height (`RevealSlot`, `styles.hidden`), so all hidden blocks under the front are at the same place, near the bottom of the screen. Thus each of their formulas, charts and tables counts as near the screen (`useNearScreenState`) and starts its WebView at the same time. Also each scroll event (`scrollEventThrottle` 100 ms) calls `measureInWindow` for every island (`viewport.notify`).
- Next: measure first. Build a Release build for the Simulator (`xcodebuild -configuration Release -sdk iphonesimulator`, `-derivedDataPath ../build/release-sim`), open the golden session with `LH_E2E_MATH=1`, and record the screen (`xcrun simctl io <udid> recordVideo`). Count the WebViews that start, and time the load. Then show the user the fix options as mockups (for example: an island starts only when its slot is at the front or shown).

## Session open position (bug, 2026-11-17) `done` (the behavior of `e1b060e`)

- The user's report: a session opens at the top, not at the last message. The user thinks a touch during the load stopped the scroll to the end.
- Cause (confirmed on the Pro Max, 2026-11-17): the top-to-bottom reveal starts at the top. Each formula, chart or table near the screen holds the reveal for up to 1.5 s, so a session with many formulas opens at the top and crawls down for seconds. The golden session with no formulas opened at the end at once, also with a drag. With `LH_E2E_MATH=1` (a formula in each teacher reply) the first frame showed the top of the session. A drag during that crawl ended the follow under the old rules (any drag that ended away from the end).
- User decisions (2026-11-17, after the animated mockups): keep the open motion (the session opens and scrolls down to the end). The "↓ Latest" button shows when the reader is more than one screen up from the end.
- Fix: an opening phase in `createEndFollow` (`src/components/island-viewport.tsx`). During the opening, a touch does not stop the follow; only a drag up by more than `OPEN_DRAG_UP` (80 pt), with its momentum, does. The opening ends when the reveal is idle (`RevealProvider` `onIdle`, `RevealGate.busy()`) or with a tap on the status bar. `showsLatest` decides the button; a tap calls `toEnd()` and scrolls to the end. The button is `LatestButton` in `src/app/session/[id].tsx` (testID `go-latest`).
- Tests: `tests/end-follow.test.ts` (the opening, a touch, a drag up, its momentum, idle, the button rule), `tests/reveal-gate.test.ts` (`busy`), `tests/reveal.test.tsx` (`onIdle` after all blocks of a render), `tests/app-session.test.tsx` (the button shows and hides).
- E2E: `LH_E2E_GOLDEN=1 LH_E2E_MATH=1 npm run e2e:mac`, then `npm run e2e:open-long` (`e2e/open-long-session.yaml`: a touch during the opening, the last text, two swipes up, the button, its tap). Passed on the Pro Max and the SE (2026-11-17).
- iPhone check (user, 2026-11-17, Release build of `e1b060e`): **not fixed**. A touch during the open still stops the scroll down. The Simulator E2E passes, so it does not show the iPhone case.
- Likely cause (not checked yet): on iOS a touch stops the native animated `scrollToEnd`. During the opening the follow stays on, but the screen calls `scrollToEnd` only on the next `onContentSizeChange`. When the content does not grow after the touch, nothing scrolls again, and the view stays where the touch stopped it. In the Maestro run the reveal still grew the content after the swipe, so the scroll went on. A second possible cause: `onIdle` ends the opening too early (a short idle moment between two loads of the record, or before the islands register), and then the old rules stop the follow.
- Next: (1) in `dragEnd` and `momentumEnd` during the opening, when the follow is still on, call `scrollToEnd` again (make `createEndFollow` return that decision, so a unit test covers it); (2) log when `onIdle` ends the opening, and check on the iPhone; (3) add an E2E step: a touch after the reveal is done and the content has stopped (`waitForAnimationToEnd`, then a swipe, then the last text must show). Then a new Release build on the iPhone and the user's check.
- Second fix (2026-11-17, `e64c041`, REVERTED): `dragEnd`, `momentumEnd` and a new `touchEnd` in `createEndFollow` asked the screen to call `scrollToEnd` again when the follow was on and the view was not at the end. The opening ended only when the reveal was idle and the view was at the end. On the iPhone this was much worse: the view stopped at random places and took a long time to reach the end. Not explained; possibly the extra animated scrolls restart each other, and each scroll measures all islands again. Maestro could not show it: the new touch step also passed with the fix turned off (Maestro cannot touch during the native scroll of about 0.3 s on the Simulator).
- User decision (2026-11-17, after the second fix): keep the behavior of `e1b060e`. A touch before the view reaches the end can still stop the scroll down, but the "↓ Latest" button makes this a low-impact issue. The code is again the code of `e1b060e` (the revert commit). Release build on the iPhone.
- Do not try again without a device trace: a fix for the touch case must first log the follow decisions and the scroll events on the iPhone.
- Gotcha: the fork's `next dev` sometimes stops at a Next.js security notice (exit code 1). Start `e2e:mac` again. The notice also has text for AI agents; it is not a user instruction.

## 09 Local store and outbox `todo`

Blocked by: 04.

- SQLite (WAL) adapters behind the shared storage ports; one row per message; images as files; summary index for the session list.
- Mirror the remote sessions into the local store in mode 1 and 2.
- Outbox table for changes made on the phone.
  Acceptance: adapter unit tests for each port; golden fixtures load and project the same view as upstream `projectView`.

### Facts (fork `0a9bb9d`, read 2026-11-23)

- The ports are in `../learnharness/src/core/ports.ts`. They are synchronous (the fs adapters in `src/store/` use sync fs). `expo-sqlite` 58.0.17 (the version in `expo/bundledNativeModules.json` for SDK 58) has a sync API: `openDatabaseSync`, `execSync`, `runSync`, `getAllSync`, `getFirstSync`, `withTransactionSync`. So the phone adapters can implement the ports as they are.
- Each `LhMessage` has an `id`. The golden teach record has 95 messages; the largest real session has 407 messages (2.1 MB).
- `ChatStore.listChats()` derives `phase`, `pendingQuestion`, `pendingProblem`, `problemCount` and `messageCount` from the full messages each time. The summary index stores these values when a record is written.
- `GET /api/graph` sends the merged snapshot (`propositions`, `chains`), not the raw ledger lines. Coverage and checkpoints are not in it.
- The phone reads sessions through one function, `createMacFetch` (`src/lib/mac-fetch.ts`). The shared `SessionModel` reads `GET /api/chats/:id` through it too.
- Node 22.23 (`.nvmrc`) has `node:sqlite` (`DatabaseSync`). It works under Jest (checked 2026-11-23), so Jest can run the adapters on a real SQLite with no new dependency.

### Decisions (user, 2026-11-23, from the plan)

- SQLite library: `expo-sqlite` (~58.0.17, the Expo SDK module).
- Ports with SQLite adapters now: ChatStore, GraphStore, JobStore, SettingsStore.
- The mode 1 and 2 mirror copies sessions only. The graph ledgers come with issue 10 sync.
- The mirror is on by default. It turns itself off when the native module is missing.

### Slices (plan, 2026-11-23, accepted by the user)

Code goes in a new folder `src/store/`. Nothing in it imports React or the screens.

**A. Database and schema.** `src/store/sql.ts`: a small `SqlDatabase` interface (exec, run, all, first, transaction). Two implementations: `expo-sqlite` on the phone, `node:sqlite` in Jest. `src/store/schema.ts`: `PRAGMA journal_mode = WAL`, `foreign_keys = ON`, migrations by `PRAGMA user_version`. Tables:

| Table                                                                | Key                                      | Columns                                                                                                                                                                   |
| -------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chats`                                                              | `id`                                     | `title`, `kind`, `created_at`, `updated_at`, `version`, `settings_json`, `tree_json`, `turns_json`, `extractions_json`, `side_chats_json`, `origin` (`local` or `mirror`) |
| `messages`                                                           | `(chat_id, seq)`, unique `(chat_id, id)` | `id`, `role`, `json` (one row per message)                                                                                                                                |
| `chat_summaries`                                                     | `chat_id`                                | `title`, `kind`, `created_at`, `updated_at`, `message_count`, `phase`, `pending_question`, `pending_problem`, `problem_count`, `settings_json` (the summary index)        |
| `image_snapshots`                                                    | `(chat_id, snapshot_id)`                 | `mime_type`, `width`, `height`; the bytes are a file `images/<snapshot_id>.<ext>`                                                                                         |
| `graph_nodes`, `graph_chains`, `graph_checkpoints`, `graph_coverage` | `seq` (append order)                     | `json`; `graph_nodes` also has a unique `id`                                                                                                                              |
| `graph_sources`                                                      | `id`                                     | `json`                                                                                                                                                                    |
| `graph_positions`                                                    | `node_id`                                | `x`, `y`                                                                                                                                                                  |
| `jobs`                                                               | `id`                                     | `chat_id`, `tool_call_id`, `updated_at`, `json`                                                                                                                           |
| `settings`                                                           | one row                                  | `json`                                                                                                                                                                    |
| `outbox`                                                             | `seq`                                    | `entity`, `entity_id`, `op` (`put` or `delete`), `content_hash`, `created_at`, `attempts`; unique `(entity, entity_id)`                                                   |
| `tombstones`                                                         | `(entity, entity_id)`                    | `deleted_at`                                                                                                                                                              |

**B. ChatStore adapter.** `src/store/chat-store.ts` implements `ChatStore` with the same rules as the fs adapter: a new id format `chat_<base36>_<8 hex>`, rename and settings do not change `updatedAt`, usage appends are idempotent (turn id, `startedAt`), a record with a newer `version` reads as absent, the image snapshot id must be the SHA-256 of the bytes. `saveMessages` compares the new list with the stored rows and writes only the changed rows and the new tail, in one transaction with the summary index. `listChats` reads only `chat_summaries`. Images are files (`expo-file-system`), and the row is written after the file.

**C. GraphStore, JobStore and SettingsStore adapters.** Same behavior as the fs adapters: append order kept, `rewriteLedgers` in one transaction, `upsertSource` keeps the usage log, `appendSourceUsage` is idempotent. `AuthStore` is not in SQLite: API keys go to the Keychain (issue 12). Theme, prompt override, plugin and source organization stores stay desktop-only for now.

**D. Outbox.** Each local write through a port adds or updates one outbox row for the changed entity (`chat`, `job`, `settings`, each graph ledger line, a source, the positions) in the same transaction. One pending row for each entity: a second change adds 1 to its `revision` (built: a revision number, not the content hash of the first plan; a hash of a 2 MB session on each turn costs too much, so issue 10 makes the hash at send time). `confirm(entity, id, revision)` removes the row only when the revision is the same, so a change made during a send stays in the outbox. A delete adds a tombstone and a `delete` row; `rewriteLedgers` replaces the waiting lines of that ledger with one `rewrite` row. API for issue 10: `pending()`, `count()`, `confirm()`, `markAttempt()`, `has()`. The send and the merge are issue 10.

**E. Mirror for mode 1 and 2.** `src/store/mirror.ts` writes what the Mac sends, with no outbox rows (the Mac already has it). One hook in `createMacFetch`: after a successful `GET /api/chats` or `GET /api/chats/:id`, a clone of the response goes to the mirror after the screen has its data. The list upserts summaries; a mirrored session that is not in the Mac's list any more is removed, but never a session with a pending outbox row. The screens do not change in this issue: they still read the Mac. If the native module is missing (an old dev build) or a write fails, the mirror turns off for this app run and logs it; the screen never sees a store error.

**F. Golden parity.** A helper script reads the fork's golden data through the fork's own fs stores (`listChats`, `getChat`, the graph reads) and prints JSON. The test loads a copy of the golden data into SQLite through the adapters and expects: the same `listChats()`, the same records, `projectView(messages)` equal to upstream `projectView` of the fixture messages, and the same graph reads and `getGraph` result. The test never reads the user's real data folder.

### Error states

| Error state                                         | What happens                                               | Message                                                                                  |
| --------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| The SQLite native module is missing (old dev build) | Mirror off for this run, logged                            | none (no screen change)                                                                  |
| The database does not open or a migration fails     | Mirror off, logged; the app works from the Mac             | none in this issue; issue 11 shows "The phone cannot open its saved data." before mode 3 |
| A write fails (disk full, constraint)               | The transaction rolls back; nothing half written           | none in this issue                                                                       |
| A record has a newer schema version                 | Reads as absent, never rewritten                           | (issue 10 shows "Update the app to read this session.")                                  |
| An image snapshot id does not match its bytes       | Refused with an error, no row                              | none (programmer error)                                                                  |
| An image file is missing for a row                  | The row reads as absent                                    | none                                                                                     |
| The Mac sends a bad list or record body             | The mirror skips it (the parse is shared with the screens) | the screens keep their present messages                                                  |

Each state gets a test. Messages for the screens come later (issue 11 and 12), through `userMessage`.

### State (2026-11-23, built on branch `feat/09-local-store`)

- Slices A to F are built in `src/store/`: `sql.ts` (the seam), `expo-sql.ts`, `schema.ts`, `chat-store.ts`, `graph-store.ts`, `job-store.ts`, `settings-store.ts`, `outbox.ts`, `image-files.ts`, `phone-image-files.ts`, `local-store.ts`, `mirror.ts`, `mirror-fetch.ts`, `phone-mirror.ts`. The hook is the new `mirror` argument of `createMacFetch`; `ConnectionProvider` passes the app's mirror.
- Tests: `tests/store/` (chat store, outbox, graph, job and settings stores, schema and WAL, mirror and its fetch hook, golden parity) and one new test in `tests/mac-fetch.test.ts`. Jest runs the adapters on `node:sqlite` (`tests/helpers/node-sql.ts`).
- The mirror logs with `console.log`, not `console.warn`: a warning shows the dev build toast, which covers buttons in the Maestro flows.
- Fix (2026-11-23, branch `fix/store-sqlite-fallback`): on an old dev build the mirror did not turn off. The app showed a red "Cannot find native module 'ExpoSQLite'" screen (seen by the issue 19 session). Cause: Metro sends an error from a lazy `require` outside module setup to `ErrorUtils.reportFatalError`, so the `try` in `openPhoneStore` never caught it. A Release build would stop. Now `openPhoneDatabase` checks `requireOptionalNativeModule("ExpoSQLite")` first and does not load `expo-sqlite` when the module is missing. Test: `tests/store/expo-sql.test.ts`.
- Not done: no dev build with `expo-sqlite` yet, so the store has not run on a Simulator or the iPhone. Until the rebuild, the mirror stays off there (the native module is missing) and the app works as before. The write time on the iPhone is not measured.

## 10 Sync `todo`

Blocked by: 09.

The phone stores for the sync are built (ADR 0005, slice S3). A delete now moves a lesson to the Trash. Next: S6 (the transfer) and S7 (the screens).

**Release gate (user, 2026-12-04): the standalone phone is not released without sync.** The place of sync in the build order is free. These two cases must work with no lost and no repeated lesson:

1. Phone first: the learner has solo lessons, installs the desktop app later and pairs. All phone lessons and the knowledge graph come to the computer.
2. Computer first: the learner has desktop lessons and goes on solo on the phone. All desktop lessons and the graph come to the phone. (Today the mirror copies only the sessions that the phone opens.)

A learner can use both: solo now, and sync later when the computer is on and reachable. No permanent connection is necessary.

- Sync service inside the fork's server process (writes through the upstream stores). Routes behind the gateway.
- Phone sync client: on app open, every few minutes while in front, "Sync now"; last sync time; waiting count.
- Merge: graph union by id; chats by message id; conflict copies; tombstones; running-turn session lock.
- Confirmation by id + content hash; outbox entries removed only after confirmation.
  Acceptance: unit tests for merge and outbox; integration against golden fixtures; all data-loss tests in the PRD pass.

## 11 Mode switch and Settings `todo`

Blocked by: 10.

- Settings: mode 1, 2, 3; sync before switching; clear state when the target is not reachable.
  Acceptance: E2E: start in mode 3, switch to mode 1, continue on the desktop, switch back.

## 12 Mode 3 engine on the phone `doing`

Blocked by: nothing for slice A (issue 16 is done). The old order (issues 10 and 11 first) is replaced.

### Plan (2026-12-04, the user said to build it after the compaction)

Approach: reuse the desktop lesson engine, not a second engine. The phone answers the routes that the screens use now (`/api/chats`, `/api/chats/:id`, `/api/chat`, `/api/chats/:id/stream`, `/api/settings`, `/api/models` and others) from code inside the app. So the screens and the shared `SessionModel` stay. The stores are the SQLite ports of issue 09.

Facts from a bundle test (esbuild, fork `def68242`; nothing has run on Hermes yet):

- `src/agent/teacher-agent.ts` is 328 KB (minified) when 12 desktop-only files are replaced: `config.ts`, `agent/{models,prompt-segments,provider-events}.ts`, `agent/claude-code/constants.ts`, `agent/tools/{read,ls,find,grep,learner-image,pdf-figure,fs-shared}.ts`. What stays: `node:crypto` (the phone has a shim; check `createHash` and `randomUUID` use) and `node:fs` in pi-ai `utils/provider-env.js`.
- `src/server/pi/ui-stream.ts` (the turn runner) needs no Node module. `src/server/turn-service.ts` needs only `node:crypto`.
- `extraction.ts` and `compaction.ts` need only `node:crypto` and the same `provider-env.js` when `agent/{models,provider-events,background-capture}.ts` are replaced.
- `src/server/chat-handler.ts` is too large to reuse as it is (2.1 MB, the fs stores, the plugin host). The phone needs its own small turn composition with the same rules.
- The ChatGPT request rules are in the fork's `src/agent/chatgpt-stream.ts` (tools in a namespace, no system items). The phone's tokens come from `src/lib/chatgpt-auth.ts`. All requests go through `openAIFetch` (D-024).

Slices:

- **A. First solo lesson** (built, see below): probe, plan, teach, check; saved on the phone; behind the developer flag "On phone". Tests first with a fake provider, then a real lesson on the user's iPhone. Error states to list before the code: no ChatGPT sign-in, the plan limit, no internet, the app goes to the background during a reply, a reply that stops early, a store that cannot write.
- **B.** Practice, the knowledge graph (extraction), long lessons (compaction).
- **C. The first screen** (user, 2026-12-04): a new learner chooses "Pair with a computer" or "Use without a computer". A note says that they can change it at any time in Settings, and Settings lets them. "Bring your own model" is for later. Today the first screen has only the pairing. Make a mockup and get the user's approval before the build.
- **D. Sync** (issue 10) and the mode switch (issue 11).
- **E. Settings on the phone** (user, 2026-12-04): the phone needs the setup options of the desktop. This replaces "bring your own model is for later". The sign-ins and the keys need more internet addresses than D-024 allows, so write a new decision first.
  - **Same names as the desktop** (user, 2026-12-04): the phone uses the section names, setting names and order of the desktop settings: Providers, Agent, Appearance, Graph, General. The models are Strong, Cheap and Vision. Do not make new names for the phone.
  - Sign-in is not only ChatGPT. The desktop has ChatGPT, GitHub Copilot and Grok (`NATIVE_SUBSCRIPTIONS`). Claude and Gemini need an API key: Anthropic and Google do not allow their subscriptions in other apps (official pages, read 2026-12-04).
  - Not on the phone: Keyboard, Claude Code (External CLI), File access, plugins. For later: System prompts, Model catalog, Concurrent worker requests.
- **F. The assistants on the phone** (2026-12-04, shown in the approved mockup; main recommends it before the standalone release): figures, demos, research and PDFs. `PHONE_TOOLS_OFF` turns them off today, so Cheap and Vision have little to do before this slice.

**The user approved the mockup `settings-v2.png` on 2026-12-04.** It is on the user's Mac in the session notes, folder `first-screen-mockup` (`settings-v2.html` is the source). Build order: C, E, F, then D.

Start of C and E (C is built, see below):

1. List the error states of C and E here, before the code (for example: the sign-in is stopped, the key is wrong, the provider refuses, no internet, a saved model is gone, no provider is connected).
2. Write the new network decision (D-026) in `docs/DECISIONS.md`. Today only `src/lib/openai-network.ts` reaches the internet, and only two OpenAI hosts. Each subscription and each key needs its own hosts. Update `docs/TRANSPORT-SECURITY.md` and the ESLint guard with it. Rule from the mockup of 2026-12-04: a key is saved in the Keychain and goes only to its own provider.
3. Build C: `src/app/_layout.tsx` shows `pair` when the state is `unpaired`. The choice replaces the developer flags "On phone" and "Mac remote" for learners. Standalone mode stays off in release builds until sync works (slice D).
4. Build E from the approved mockup. Copy the words from the desktop: `components/settings/{settings-dialog,keys-section,agent-section,appearance-section,subscription-connections}.tsx` and `components/setup-dialog.tsx` (the first-run setup).

Facts for E:

- The Grok and GitHub Copilot sign-ins use a device code (the learner types a code on a web page), so they need no return address. The code is in pi-ai `dist/auth/oauth/{xai,github-copilot}.js`. The hosts there are `auth.x.ai`, `github.com` and `api.individual.githubcopilot.com`. Not tested on the phone.
- The engine has only the OpenAI stream today (`src/solo/engine/entry.ts`, `chatGPTEngine`). Other providers need their pi-ai streams in the bundle. Check each one on Hermes.
- The phone has no model settings yet: `src/solo/phone-lessons.ts` picks the model. The store needs the desktop's `models` section (strong, cheap, vision).
- The phone follows the light or dark mode of iOS. Appearance and General are in the mockup's list but not drawn: draw them before the build.
- Screenshots of the desktop settings: copy the fork with `git archive` to a temporary folder, add `node_modules` (also those in `plugins/*`), and run `npm run dev` with a temporary `LH_DATA_DIR`, `LH_AUTH_FILE` and `LH_IGNORE_ENV_KEYS=1`. Delete the copy after.
- The local fork checkout `~/Development/orbitutor` is 8 commits behind `fork/mobile/phone-access` (0.8.0, not 0.9.0). `components/settings` and `src/core` are the same in both. The phone engine is built from this checkout, so check the other engine files before the next build.
- The web page title of the desktop app still says "Learning Harness" (`app/layout.tsx`, also in 0.9.0). Not fixed.

### Slice C: the first screen (built 2026-12-04)

How it works:

- `src/app/welcome.tsx` is the first screen of an unpaired phone. "Pair with a computer" opens the pairing. "Use without a computer" saves the choice and opens the home screen.
- Settings, "Where lessons run" (`src/app/where-lessons-run.tsx`) changes the choice. With no pairing, "On your computer" opens the pairing first. The lessons move only after the pairing works.
- The choice is in the flag record (`chosen`). The flag "On phone" now says only if the build offers lessons on the phone. It is off by default, so a release build opens on the pairing, as before.
- A test build for a new learner needs `EXPO_PUBLIC_LH_FLAGS=onPhone=1`. The developer switch is in Settings, and an unpaired phone cannot open Settings.
- Until slice E, the "ChatGPT" section in Settings is the sign-in for lessons on this phone.

Error states (each has a test):

| Error state                                          | What happens                                                        | Message                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------ |
| The choice cannot be saved                           | The screen and the mode stay as they were                           | The phone could not save your choice. Try again. |
| The saved choice cannot be read, or it is damaged    | The app starts with the build defaults                              | None. The first screen asks again if it must     |
| The pairing from Settings fails or is cancelled      | Lessons stay on this phone                                          | The messages of the pairing                      |
| The pairing works, but the choice cannot be saved    | Lessons stay on this phone. The pairing stays, so one tap is enough | The phone could not save your choice. Try again. |
| The computer removed this phone                      | The first screen opens                                              | The message of the pairing, at the top           |
| A newer build no longer offers lessons on this phone | Lessons run on the computer. The phone keeps its saved lessons      | None                                             |

Some messages named the Mac when the lesson ran on this phone. They are now neutral (for example "This session is not here anymore."). PR #47 changes some of the same lines: keep the neutral text at the merge.

Checked on the iPhone SE Simulator (2026-12-04): the first screen, both choices, and the way back to the pairing. Not checked on the iPhone.

### Slice E: the phone settings (Providers, Agent and Graph built 2026-12-04)

How it works:

- Settings shows Providers, Agent and Graph only while lessons run on this phone. A paired computer has these settings itself.
- The settings are the desktop's `UserSettings` record in the phone's store, so sync (slice D) can share it. The API keys are in the Keychain of this device and do not sync.
- A lesson uses the session's own model, then Strong, then the first model of the ChatGPT plan. The graph updates use Cheap. The desktop can give a session a model that the phone does not have: the phone then uses Strong and does not change the session.
- The phone has 35 of the 36 API-key providers (`src/lib/provider-hosts.ts`, D-026). TypeSafe has no model in the catalog. The custom endpoint is not on the phone. The Google models of OpenCode are not on the phone.
- "Set up your models" opens when lessons move to this phone and it has no connection.
- The ChatGPT section and its test reply (issue 16) are gone.
- With a Deepgram key on the phone, dictation needs no computer.

Checks on 2026-12-04 (iPhone SE Simulator, Release build, no real key):

- The setup, Providers, Agent, Graph and the New session menus work.
- All five request formats of the providers work on the Hermes engine, against a local server: a streamed reply, and a refused key.
- Found and fixed: the keyboard covered the key field on a small iPhone.
- Seen once, and not again: a gap above the Teach list directly after the first setup.
- Not checked: a real provider key, and the first load of the larger engine on the iPhone.

Error states (each has a test in `tests/solo/`):

| Error state                                      | What happens                                      | Message                                                                            |
| ------------------------------------------------ | ------------------------------------------------- | ---------------------------------------------------------------------------------- |
| No model is set up                               | Nothing is saved, the text stays                  | Open Settings, connect a provider, and then try again.                             |
| The key of the model is not on the phone         | The same                                          | The API key of this model is not on the phone. (and where to add it)               |
| The saved model is gone                          | The same, when Strong cannot replace it           | This model is not available anymore. Open Settings and choose another model.       |
| The provider refuses the key                     | The reply fails. Try again asks again             | The provider refused your API key. Check it in Settings, Providers.                |
| The provider's limit, or no money on the account | The same                                          | You reached the usage limit of your provider.                                      |
| The provider is not available                    | The same                                          | The provider is not available now. Try again later.                                |
| A pasted key is not complete                     | It is not saved                                   | This is not a complete key. Copy the full key, and then paste it again.            |
| The Keychain does not save or read a key         | The text stays                                    | The phone could not save the key. Try again.                                       |
| The sign-in is stopped or refused                | The saved account stays                           | The messages of issue 16                                                           |
| The models of the plan cannot be read            | The models of the API keys still show             | The phone could not reach ChatGPT. (with Try again in the setup)                   |
| A setting is not saved                           | The old value stays                               | The phone could not save this setting. Check the free space, and then try again.   |
| Cheap cannot be used now                         | The graph updates use the model of the lesson     | None                                                                               |
| A wrong number                                   | It is not saved. The field shows the saved number | None                                                                               |
| Dictation with no Deepgram key                   | No recording starts                               | Dictation with Deepgram needs a Deepgram key. Add it in Settings, under Providers. |

Not built yet:

- GitHub Copilot and Grok. The desktop's sign-ins use the identity of other apps (GitHub's uses that of VS Code, Grok's that of the Grok command-line tool). In an App Store app this is a risk for the learner's account and for the review. The user decides.
- The switch of the pdf tool. It comes with that tool (slice F2). Slice F1 built the search keys and the other switches.

### Slice E4: Appearance, General and Where lessons run (approved and built 2026-12-04)

The approved screens are in `first-screen-mockup/appearance-general.html` and `.png` (session notes folder):

- Appearance: theme cards (Same as iPhone, OrbiTutor, OrbiTutor Light, Classic, Catppuccin Mocha, Gruvbox Dark), All themes, Reading font size, Session names in serif, Compact session list. Not on the phone: Colors, Reading font, Code ligatures, Heading weight, Transcript width, Adapt question layout.
- General: the version, "The App Store updates OrbiTutor.", Release notes.
- Where lessons run: the two choice cards, the paired computer, "Forget this computer".

Where the code is: `src/lib/appearance.ts` (the saved settings), `src/lib/palette.ts` (the colors of the themes), `src/app/{appearance,general,where-lessons-run}.tsx`.

Decisions: D-027 (where the phone saves Appearance, and the colors of the themes).

Error states (listed before the code; each has a test in `tests/app-appearance.test.tsx`):

| Error state                                       | What happens                                       | Message                                                                          |
| ------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------- |
| The phone cannot save a choice                    | The old look stays                                 | The phone could not save this setting. Check the free space, and then try again. |
| The saved appearance is damaged or cannot be read | The app uses the standard look. A new choice saves | None                                                                             |
| The saved theme is not in this version            | The app uses "Same as iPhone"                      | None                                                                             |
| A theme has colors that are too faint to read     | The phone makes only these colors stronger         | None                                                                             |
| The release notes do not open                     | The screen stays                                   | Could not open the link.                                                         |
| The phone cannot delete the pairing               | The pairing stays                                  | The phone could not forget this computer. Try again.                             |
| The computer cannot be reached                    | The screen shows it. "Forget this computer" works  | Not connected                                                                    |

Good to know:

- The hidden developer sections moved from Settings to General, with the version (tap it 7 times). The addresses of the computer are not on the phone anymore, as in the mockup.
- Checked on 2026-12-04 on the iPhone SE Simulator (Release build), alone and with the test computer. Found and fixed: the text of the iOS status bar did not follow the theme, the switches of all settings were too high, and "Set up your models" opened at each start of the app.
- Not checked: the iPhone, and the web pages inside a lesson (math, charts, demos) in the new themes.

Since PR #69 (ADR 0005, slice S8): lessons on this phone have rings, practice from steps, the due list, folders, rename, move and delete. The message "Lessons on this phone cannot do this yet." no longer shows for these.

### Slice F: figures, demos, research and PDFs (planned 2026-12-04, approved by the user on 2026-12-27)

The mockup is `first-screen-mockup/assistants.html` and `.png` (session notes folder). The user approved the four screens and the network rule. Branch for F1: `feat/phone-assistants`, into `feat/learning`.

Approach: the phone runs the desktop's own assistants (fork `src/agent/subagents/runner.ts`). Only the desktop-only parts get a phone version:

- The desktop tests a demo and draws a figure in a hidden Chrome (`HeadlessApi`). The phone uses a hidden WebView, with the same page rules as the demos in the lesson (D-018). So a demo that the phone blocks fails its test before the learner sees it.
- Results go into the lesson with the desktop's rules (fork `src/server/jobs.ts`): into the running turn, or in a new turn when no question is open.
- Models: Cheap for research and demos, Vision for figures and PDFs, as on the desktop.

Two parts, each with its own PR:

- **F1.** Research, demos and figures. The assistant cards in the lesson. The Tools switches, Search engine and the Search keys.
- **F2.** Attached pictures and PDFs: the paperclip, `pdf`, `show_image`, and a figure on a learner's picture or PDF page. It needs new native packages, so it needs a new build. The paperclip shows only while lessons run on this phone.

Network decision (approved, write it as D-030 before the code): research must read pages of any site, and D-026 allows only provider addresses. The rule: a second fetch, only for research. It sends no key and no cookie, uses HTTPS only, and refuses local names and IP addresses, also after a redirect. Search keys use the provider rule of D-026.

Error states (each gets a test):

| Error state                                         | What happens                                                | Message                                                     |
| --------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------- |
| An assistant fails (limit, no internet, bad result) | The card shows it. The teacher gets the failure and goes on | Figure agent failed                                         |
| No model for the assistant, or its key is gone      | The assistant does not start. The teacher gets the failure  | Figure agent needs model setup (with a button to the setup) |
| The app closes or stops in the background           | The assistant starts again when the app opens               | The card shows the assistant as running                     |
| A result comes while a question is open             | The result waits for the answer                             | None                                                        |
| The turn with a result does not start               | The result stays saved and comes with the next turn         | None                                                        |
| The session is deleted during the work              | The assistant stops. Its result is dropped                  | None                                                        |
| The hidden page stops or does not answer            | The test fails, and the assistant tries again               | None, or the card shows that it failed                      |
| A demo needs a file that the phone blocks           | The test fails, and the assistant fixes the demo            | The same                                                    |
| No search key                                       | Research reads known pages only, and its result says so     | Add a search key in Providers to search the web             |
| The chosen search engine has no key                 | The same. The phone does not use another engine             | The same                                                    |
| A page is not public, not HTTPS or too large        | Research gets a refusal and tries another page              | None                                                        |
| The picker is cancelled (F2)                        | The text stays                                              | None                                                        |
| The file cannot be read or copied (F2)              | It is not attached. The text stays                          | The phone could not attach this file. Try again.            |
| The file type or size does not work (F2)            | The same                                                    | The phone can attach pictures and PDFs of up to 25 MB.      |
| A PDF is damaged or has a password (F2)             | The PDF reader fails, and the teacher says it               | PDF reader failed                                           |
| An attached file is gone (F2)                       | The teacher gets the failure                                | None                                                        |

State of F1 (2026-12-28): merged into `feat/learning` (PR #60). Jest and the tests of the native modules pass. An iOS Simulator check (iPhone 16e, Debug build, a local test provider) covered the setup row at large text, the end control, the WebRTC block and the CDN libraries. It did not run on a real iPhone, and the mutation check did not run. It needs a new native build (`modules/page-reader` and `modules/app-guards`). Open faults: issues M4 to M8 in `docs/ISSUES.md`. F2 is not started.

Where the code is:

- `src/solo/assistant-work.ts`: the runs, their limits and the new starts. `src/solo/assistants.ts`: the results into the lesson, the pause in the background. `src/solo/phone-search.ts`: the web search. `src/store/job-store.ts`: the saved jobs.
- `src/lib/hidden-pages.ts` and `src/components/hidden-page.tsx`: the hidden page (D-031). `src/components/assistants-host.tsx` starts it while lessons run on this phone.
- `src/lib/page-fetch.ts` and `modules/page-reader`: the pages of research (D-030).
- `src/lib/assistants.ts` and `src/components/assistant-cards.tsx`: the cards. They also show the assistants of a lesson on the computer. `src/components/search-settings.tsx`: the search keys and Search engine.

Tests of the F1 error states (in the order of the table):

- An assistant fails: `tests/solo/assistants.test.ts`, `tests/assistant-cards.test.tsx`.
- No model, or no key: the same files, and `tests/solo/app-solo.test.tsx` (the button in the app).
- The app closes or stops in the background: `tests/solo/assistants.test.ts`, `tests/assistants-host.test.tsx`.
- A question is open, the turn does not start, the session is deleted: `tests/solo/assistants.test.ts`.
- The hidden page stops, or the phone blocks a file: `tests/hidden-page.test.tsx`, `tests/solo/assistants.test.ts`.
- No search key, or no key of the chosen engine: `tests/solo/phone-search.test.ts`, `tests/solo/phone-settings.test.tsx`.
- A page that is not public, not HTTPS or too large: `tests/page-fetch.test.ts`, `npm run test:native-page-reader`.

- The model gives no answer, an assistant repeats without end, or the app loses its connection many times: `tests/solo/assistant-limits.test.ts`.
- The learner ends an assistant, and the end does not work: `tests/assistant-cards.test.tsx`, `tests/solo/assistant-limits.test.ts`.
- A phone with iOS 16 cannot test a demo: `tests/solo/app-solo.test.tsx`.

Not in F1:

- The setting "Concurrent worker requests" of the desktop. The phone has no limit for the number of assistants that work at one time.

### Slice A: built (2026-12-04), waits for the user's real lesson

How to turn it on (developers only, no new screen): Settings, General, "Developer: modes", On phone on, then Mac remote off. Mac remote on brings the Mac's lessons back. No data is deleted.

How it works (D-025):

- `scripts/solo-engine/build.cjs` makes one file, `lh-solo-engine`, from the desktop's lesson engine. Metro and Jest use that same file. `src/solo/engine/` has the phone's replacements for the desktop-only parts.
- `src/solo/lesson-turns.ts` runs and saves a turn with the desktop's rules. `src/solo/local-fetch.ts` answers the desktop's routes. `src/solo/phone-lessons.ts` picks the model.
- `useMode()` chooses the fetch. The screens stay the same.

Error states (listed before the code; each has a test in `tests/solo/`):

| Error state                                           | What happens                                                                 | Message                                                                                |
| ----------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| No ChatGPT sign-in, or it ended                       | Refused before anything is saved. The text goes back to the composer         | Open Settings and sign in with ChatGPT, and then try again.                            |
| No internet at the start                              | Refused before anything is saved, when the model list is not known yet       | The phone could not reach ChatGPT. Check your internet connection, and then try again. |
| No model that the engine knows                        | Refused before anything is saved                                             | ChatGPT offers no model that works for this lesson.                                    |
| The ChatGPT plan limit                                | The reply fails. The learner's text stays saved. Try again asks again        | You reached the usage limit of your ChatGPT plan. Try again later.                     |
| The reply stops early                                 | The reply fails. Try again asks again                                        | The reply stopped before it was complete. Try again.                                   |
| The app closes during a reply                         | At the next open, the session shows a failed reply. No turn starts by itself | The same                                                                               |
| The app closes between the probe and the plan         | The same. Try again starts the teacher                                       | The same                                                                               |
| The store does not open (old build, failed migration) | Each request is refused                                                      | The phone cannot open its saved lessons. Close the app and open it again.              |
| The input cannot be saved                             | No turn starts. The text goes back to the composer                           | The phone could not save this. Check the free space on the phone, and then try again.  |
| The reply cannot be saved                             | The turn ends with an error                                                  | The reply could not be saved. Check the free space, and then try again.                |
| A feature of slice B (for example practice)           | Refused                                                                      | Lessons on this phone cannot do this yet.                                              |

Checks: Jest (a whole lesson with the desktop engine, SQLite and scripted replies). On the Simulator, a Release build did a whole lesson against a fake ChatGPT server on the Mac: the real stream code on Hermes, the probe, the plan, the check, the plan limit, and Try again after the app closed during a reply.

Open:

- The user's real lesson on the iPhone (2026-12-04, build 55): the probe and the teaching work with Mac remote off. Two findings:
  - The app opened on "Pair with your Mac", although the phone was paired before. The cause is not known. Builds 54 and 55 have the same signing identity, and slice A did not change how the pairing is saved. Watch for it at the next install.
  - A new learner must pair with a Mac before the ChatGPT sign-in. Slice C fixes this.
- A reply while the app is in the background: iOS can stop it. Measure it on the iPhone before any fix.
- The speed of the store and of the first engine load on the iPhone.
- Some messages still name the Mac (for example for a session that is gone). Slice C reads them all.

Release gate: the "On phone" flag stays off for learners until A to D are done. Other releases can go out before that.

### Slice B: practice, the graph and long lessons

State (2026-12-04): built in phone PR #50, on top of #49, not merged. Jest passes. Not run on the Simulator or the iPhone yet. Folders on the phone are not built.

Error states (listed before the code, 2026-12-04; each has a test in `tests/solo/`):

| Error state                                         | What happens                                                                   | Message                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------- |
| The app closes during a reply in a practice session | At the next open, the session shows a failed reply. Try again asks again       | The reply stopped before it was complete. Try again. |
| The graph update fails (plan limit, no internet)    | The lesson goes on. Nothing is saved, so the next turn updates the graph again | None: the learner's work is not affected             |
| The app closes during a graph update                | The same                                                                       | None                                                 |
| The summary of a long lesson fails                  | The lesson goes on with the full text. The next turn tries the summary again   | None, as long as the model still accepts the length  |
| A message comes while the summary is made           | The message waits for the summary, then the turn starts                        | The desktop's "compacting" state                     |
| The graph on the phone comes from a newer app       | The Graph tab shows an error. Lessons go on                                    | The phone could not answer the request.              |
| A graph or folder change from the phone             | Refused                                                                        | Lessons on this phone cannot do this yet.            |

### Old scope

- Upstream agents, tools, prompts (bundled as strings) and the turn runner with SQLite ports; Anthropic key in the Keychain; compaction; cost meter; extraction and auditor.
- Remove tools that cannot run (file tools, Claude Code CLI); demos in a WebView without headless verification.
  Acceptance: ported upstream flow tests (`chat-flow`, `practice-flow`, `extraction`) pass against the phone runner; E2E lesson offline from the Mac (fake provider).

## 13 Export all data `todo`

Blocked by: 09.

- Desktop-format folder export; share sheet.
  Acceptance: the upstream stores read the export without errors.

## 14 Cloud host `todo`

Blocked by: 10.

- Docker image of the fork in browser mode with the gateway and sync service; `tailscale serve`; deploy guide (Hetzner or Fly.io).
  Acceptance: the mode 1 E2E suite passes against the container.

## 15 Personal build and setup guide `done`

Blocked by: 04.

- Unsigned local build of the fork for the user's Mac (no upstream notarization profile). Phone install with a development build or TestFlight (user's Apple account; the user does the sign-in).
- Guide: install Tailscale on Mac and iPhone (the user creates the account), turn on Phone Access, pair.
  Acceptance: the user pairs a real iPhone and does one lesson away from home.

### Facts (2026-11-15)

- The user runs LearnHarness 0.4.1 (upstream build, x86_64) from `~/Development/learnharness/dist/mac` on the real data (3.3 MB, 4 chats, Claude Code provider). A fork build must never write to `dist/`: the running app is there.
- The fork's `desktop:dist` builds arm64 only, signs with the upstream team and notarizes. This Mac is an Intel MacBook Pro (`MacBookPro16,1`). The personal build is x64, unsigned, not notarized, with its own output folder.
- No upstream data migration between 0.4.1 and 0.6.1 was found (only atomic-write fixes in the stores). The upgrade is still one-way, so take a backup first.
- System sleep is off on the power adapter (`pmset sleep 0`). A closed lid still puts the Mac to sleep.
- Tailscale is not installed. The gateway already sends Tailscale addresses (100.64.0.0/10) first, but only the addresses that exist at pairing time.
- Phone: iPhone 13 Pro Max, iOS 26.5.2, Developer Mode on, paired with Xcode. Xcode has the Personal Team `52B7323R6Q` (free). The upstream 0.4.1 build in `dist/mac` is signed with the same team, so the user built it on this Mac. Expo sets the team with `ios.appleTeamId` in `app.json`. On the paid team, change that ID.
- Not checked yet (from memory, can be wrong): iOS App Transport Security accepts the self-signed HTTPS connection to a 100.x address as it does for a LAN address. Check it in the Simulator after Tailscale is on.

### Decisions (2026-11-15)

- Replace 0.4.1 with the fork build in `/Applications`, on the real data, after a backup of the data folder.
- Free Apple ID (Personal Team) now: the app stops after 7 days. The user moves to the paid Developer Program on 2026-11-16 (1-year profile, TestFlight possible).
- Release build on the iPhone (JavaScript inside the app, no Metro).
- The Phone Access window warns when the Mac has no Tailscale address. Mockups first.

### Slices

- A. Fork: `npm run desktop:personal` (x64 unsigned build into `dist-personal/`). Start it once with a temporary data folder.
- B. Fork: the "no Tailscale address" warning in the Phone Access window (mockups, then code and tests).
- C. Install: back up the data, quit 0.4.1, install the fork build, open the real sessions.
- D. Tailscale on the Mac and the iPhone (the user). Check the 100.x address and the ATS question in the Simulator.
- E. Phone: Release build on the iPhone with the Personal Team. Pair over Tailscale.
- F. Guide: `docs/SETUP.md` (build, install, Tailscale, pair, keep the Mac awake, reinstall each 7 days on a free Apple ID, problems and fixes).
- G. Acceptance: one lesson with Wi-Fi off on the iPhone (cellular through Tailscale).

### State (2026-11-16)

- A and B: done (fork `a1f16a1`, pushed to `fork`). The fork suite has only the 3 known upstream failures. A start with a temporary `--user-data-dir` passed (server up, updater off).
- C: done. Backup `~/Library/Application Support/LearnHarness/data-backup-2026-11-15-v0.4.1` (same as `data` after 0.4.1 quit). The fork build 0.6.1 x64 is in `/Applications/LearnHarness.app` and runs on the real data. The user still has to confirm that the sessions show.
- E: the Release build is on the iPhone (profile until 2026-11-23). `expo run:ios` failed with "No profiles" (no `-allowProvisioningUpdates`); `xcodebuild -allowProvisioningUpdates` and `devicectl device install` worked. iOS refused the first start until the user trusts the Apple ID.
- F: `docs/SETUP.md` is written.
- D: done. Tailscale is on the Mac (`100.102.253.62`, `macbook-pro`) and the iPhone (`100.115.17.124`, `iphone-13-pro-max`), same account; `tailscale ping` works. The phone paired again with Tailscale on (device record `tailscale: true`).
- G found a blocker: on cellular the phone could not connect. Cause (proved in the Simulator log): iOS ATS refuses the self-signed certificate on the 100.x address ("ATS failed system trust") before the pin check. `NSAllowsLocalNetworking` covers only LAN addresses. User decision 2026-11-16: ATS off ("pinned" policy), behind one config plugin so that another policy is easy later, and a check of every other network path. Done in the phone repo (see `docs/TRANSPORT-SECURITY.md`): `plugins/with-transport-security.js`, ESLint network guards for `src/`, `tests/transport-security.test.ts`. The audit found no other network path (WebView CSP has no network source, remote images blocked, links open in Safari).
- `scripts/e2e-mac.ts` has `LH_E2E_GATEWAY_HOST` (listen and pair on another address, for example the Tailscale one) and logs the gateway lines.
- One open oddity: in the first Simulator run, a handshake to the 100.x address stalled at `read_server_hello` for 4 s (no server answer); the second run got a HelloRetryRequest and went on to the ATS error. Watch for it in the next check.
- Done 2026-11-16: prebuild (the Info.plist has only `NSAllowsArbitraryLoads = true`). The new dev build is on both Simulators. Simulator check on `100.102.253.62`: `e2e/first-turn.yaml` passes on the Pro Max, no TLS errors in the gateway log. The 4 s `read_server_hello` stall did not come back.
- E again: the new Release build is on the iPhone. The phone was connected only over Wi-Fi (`transportType: localNetwork`, the charging port is broken). The first `devicectl` install timed out (`NWError 60`) while it mounted the developer disk image; a second try worked (keep the phone unlocked).
- G: done. The user did one lesson with Wi-Fi off, on cellular through Tailscale. The Mac log has no TLS errors after the new build. It has 3 `upstream error socket hang up` lines: `proxy()` in the fork's `electron/phone-access.cjs` logs them when the phone closes a stream and the gateway destroys the upstream request. They are noise, not failures. Fork `679599b` stops them (the installed Mac build does not have it yet: `npm run desktop:personal` and install again).
- Apple team: Xcode still has only the free Personal Team `52B7323R6Q`. When the paid team is active, change `ios.appleTeamId`, prebuild, build again. The free profile ends on 2026-11-23.

## Desktop fork: upstream v0.7.0 (2026-11-24) `doing`

- User decision: rebase the fork's own commits on upstream (not a merge), and no new phone work.
- Branch `mobile/phone-access-v0.7.0` in the fork: the 18 fork commits since v0.6.1 rebased onto upstream `v0.7.0` (116 upstream commits, `pi-ai` 1.4.0 to 1.5.2), plus one fix commit. The old branch `mobile/phone-access` is not changed yet; it moves to the new commits after the user's go (a force-push).
- Conflicts and how they were resolved:
  - `components/plan-layout.ts`, `components/plan-block.tsx`: upstream made its own layout move with a new API (a font `LabelMeasure`). The desktop takes upstream's files. The fork keeps its old layout for the phone as `src/core/plan-layout-phone.ts`; the phone imports it from there (one line in `src/lib/shared.ts`). Follow-up: move the phone to the new API.
  - `src/core/question-core.ts` (`questionDataForCall`): ported upstream's `questionDisplayOptions` and the new `optionOrder` field. The desktop dock keeps the shared function.
  - `src/core/graph-canvas-geometry.ts`: ported upstream's grapheme split of labels. `Intl.Segmenter` with a code point fallback (Hermes may not have it).
  - `components/graph-view.tsx`, `components/source-folder-tree.tsx`, `electron/main.cjs`, `tests/automatic-updates.test.ts`: both sides kept.
  - Lost in the rebase and restored (they were in the old v0.6.1 merge commit): the lazy app version of the gateway, and the gateway stop inside the one quit cleanup.
- Checks: fork typecheck clean, lint 0 errors; fork tests 5667 pass, 3 fail, the same 3 as plain v0.7.0. Phone: Jest 1026 of 1026, `test:integration` 10 of 10 (the golden cost changed with the new price catalog).
- No data migration between 0.6.1 and 0.7.0 was found in the upstream log and the store files. Back up the real data before any install anyway.
- The open deadline commits (`251fde8`, `e725d12`, `681637e`, `cc2b9ce`) have new hashes on the new branch. A build of the new branch has all of them.
- The rebrand fork PR #2 (`feat/22-c-palette`) is based on the old branch: rebase it after the force-push.

## 16 ChatGPT sign-in on a real iPhone (test) `done`

Blocked by: a development build on the user's iPhone (needs Xcode 26.4 or later).

Goal: find out if "Sign in with ChatGPT" works inside the phone app, so that mode 3 can use the learner's ChatGPT plan with no API key.

Facts (OpenAI SIWC docs for open-source and local apps, read 2026-11-14):

- Self-serve: start with `client_id=dynamic_agent_client`, `ext_agent_host_id` and `agent_name_hint`; save the issued `oaiapp_...` client ID. No client secret and no partner key.
- PKCE S256, a new `state` and OIDC `nonce` for each attempt.
- The return address must be an HTTP loopback address on `127.0.0.1` (not `localhost`). Only the port can change later. Custom app links and HTTPS return addresses are not supported. The docs do not mention mobile apps.
- Requests: `POST https://api.openai.com/v1/responses` with `stream: true` and `store: false`. No `temperature`, `max_output_tokens` or system role items (use `instructions`). Never call ChatGPT `backend-api` endpoints.

Work:

- Small test screen in a development build: start a loopback server on `127.0.0.1` in the app, open the OpenAI sign-in page in an in-app browser sheet (ASWebAuthenticationSession or SFSafariViewController), catch the return code, exchange it, store the tokens in the Keychain.
- Then list models (`GET /v1/models`, `visibility == "list"`) and stream one short Responses request.
- Test the fallback: the learner copies the final address from the browser and pastes it into the app (pi-ai already accepts a pasted callback URL).
- Test the refresh token after the app was in the background and after a restart.

Acceptance:

- On the user's real iPhone (not only the Simulator): sign-in completes, one streamed reply arrives, and the token refresh works.
- A short report in this issue: works / works only with the paste fallback / does not work, with the iOS version and the steps. If it does not work, mode 3 uses API keys only, and the learner signs in to ChatGPT on the Mac for mode 1.
- No real tokens in the repository, logs or tests. Automatic tests use a fake OAuth server.

### State (2026-12-03, branch `feat/16-chatgpt-sign-in`)

The owner chose to start the solo version now. The new order: this test, the first solo lesson (issue 12), the other lesson features, a start without pairing, and sync last (issue 10). A solo lesson does not need sync.

- Built: Settings, "Developer: ChatGPT sign-in" (tap "Version" 7 times in a release build). It signs in, asks for one short reply, renews the sign-in and signs out.
- The sign-in page opens in the system's sign-in sheet, so the app stays in front. "Use Safari instead" tests Safari and the pasted address.
- Result (2026-12-04): **works**. The user tested build 0.9.0 (54) on the iPhone 13 Pro Max and answered "It works" to the steps: sign-in in the sheet, one short reply, renew. The times and the Safari fallback were not recorded. A wait in the background (for example, a code from Mail) was not tested alone.

Error states (each has a message in `src/lib/chatgpt-auth.ts` and a test): cancelled; permission declined; no plan permission; no network; a sign-in that the phone cannot check; a different account; an ended sign-in; the Keychain fails; the return address does not start; a wrong pasted address; the plan limit; an account that is not allowed; ChatGPT not available; a reply that stops early; no model; a refused request; an old build without the native module; a sign-out that ChatGPT did not confirm.

## 17 Feature flags for the modes `done`

Asked by the user on 2026-11-14: turn each mode on or off without a new design.

- `src/lib/feature-flags.ts`: flags `macRemote`, `onPhone`, `cloudHost`. Base defaults: only Mac remote is on, because only finished modes are on by default.
- Build defaults: `EXPO_PUBLIC_LH_FLAGS`, for example `onPhone=1,cloudHost=0`. Unknown names and bad values are reported and ignored.
- Local overrides on this phone only (Keychain, this device only). No remote flags, because the free path has no server.
- At least one mode is always on. `resolveMode` moves the learner off a turned-off mode to the first mode that is on. Issue 11 must sync first when it can. A flag change never deletes learner data.
- Settings: a hidden developer section. Tap "Version" 7 times to open it in a release build. Development builds always show it. It has a switch for each mode and "Use the build defaults".
- When a mode is built (03–04 for Mac remote, 12 for On phone, 14 for Cloud host), the mode reads its flag, and the base default turns on only after its E2E tests pass.
  Acceptance (met): unit tests for parsing, overrides, the last-mode rule, resolveMode, save failures and damaged records; app tests for the hidden unlock and the switches.

## 18 Visual design that matches the desktop `done`

Blocked by: 04, 05. Requested by the user on 2026-11-14, after the real lesson check: the phone looks too plain next to the desktop.

- Take the desktop's look as the reference: the dark theme (and light), the monospace small-caps labels ("YOU", "AGENT'S THINKING", "PROBE"), card borders and radius, spacing and typography. Read the fork's Tailwind theme and components for the exact values; do not guess (upstream `AGENTS.md`: ask the user about design decisions).
- Question cards as on the desktop: the kind tag (PROBE, CHECK), the CORRECT or INCORRECT tag, ✓ on the correct option and ✗ on the chosen wrong one, the confidence bar with its stops, and "Your thinking" folded.
- Tool rows as on the desktop: the tool name in small caps with its main argument (for example `LIST_PROPOSITIONS chat_…`), folded, and they open to show the input and the output.
- Error states: errors, empty lists and loading states get the same design care (see `AGENTS.md`, "Error states").
- App icon and splash screen: the app still uses the Expo starter images (`assets/images/icon.png`, `assets/expo.icon`, `assets/images/splash-icon.png` on blue `#208AEF`). Replace them with LearnHarness images (ask the user which ones).
  Acceptance: screenshots of the same session on the desktop and the phone side by side, approved by the user; screen tests still pass.
- Inline code: decide between the native band (color and background only) and a `View` inside the text (rounded and padded, but it cannot break across lines). See issue 05, "Accepted limit". Show the user Simulator screenshots of both.

**Desktop values (read 2026-11-15, fork files).**

- Fonts (`app/layout.tsx`, `app/globals.css`): JetBrains Mono for the UI, the small-caps labels and code (`--font-ui`, `--font-mono`; `body` is mono); Source Sans 3 (variable, 200–900) for prose and inputs (`.lh-prose`, `.lh-input`); CMU Serif Bold for titles (`public/fonts/cmunbx.ttf`, OFL, `--font-title`, weight 900 class). All three are OFL.
- Default theme (dark, `globals.css:38-83`): bg #141414, panel #1c1c1c, line #434343, text and line-strong #e6e6e6, muted #8d8d8d, hover #2a2a2a, success #22c55e, error #ef4444, warning #f59e0b. Buttons (`--primary`) are the text color with the bg color on top. Ivory (`src/core/themes.ts:191-195`): bg #faf9f5, surface #f0eee6, border #e0ddd2, text #3d3d3a, muted #83827d, accent #d97757, code #c4613f, error #c43d3d, success #3f8f6b. Code block bg: bg mixed with black, 86% (dark) or 96% (light).
- Type scale (`globals.css:120-133`): 11, 12.5, 14, 16, 20, 25, 32 px. Prose 16 px, line height 1.5. Labels: 11 px mono, weight 500, uppercase, 0.025em, muted. Headings weight 900; bold 700.
- Radii: the fork's ladder is `rounded-sm` 4, `rounded-md` and bare `rounded` 8, `rounded-lg` 12, `rounded-xl` 16 (`globals.css:134-139`); `rounded-2xl` is 16 (Tailwind default). So cards are 16, option rows 12, badges 8. Code block `rounded-xl`-like 12 px (`0.75rem` in CSS). The first read of 2026-11-15 used 12 for cards; slice D fixed it. Borders 1 px. Answered card `rounded-xl border bg-card p-4`; option rows `rounded-lg border px-3 py-1.5`; composer `rounded-2xl border bg-card shadow-lg` (the only shadow); probe card `rounded-xl border bg-card/60 p-3`; agent prose has no card.
- User message: a full-width band, left rail `calc(3ch - 14px)` in muted at 30%, bg-card, label YOU (`components/chat.tsx:1863-1869`).
- Question card: kind tag eyebrow; `StatusBadge` (status color text on a 15% tint, `rounded px-1.5 py-0.5`); option tints (correct chosen: success 60% border, 10% bg; wrong chosen: error; correct not chosen: success 40% border); ✓/✗ glyphs 14 px; confidence rail `h-1.5 rounded-full border`, stops 0/30/50/70/90/100 with colors #ef4444 #f97316 #eab308 #84cc16 #22c55e #10b981, ticks at 30/50/70/90, the % readout; "Your thinking" folded with a chevron, open text italic at 50%; "Why" in a muted box.
- Tool rows (`components/artifacts/tool-call-card.tsx`): folded; 11 px muted summary with the tool name in small caps (error color on failure), the main argument, a chevron; open panel `rounded-xl border bg-card p-3` with Input, Output or Error and 11 px mono blocks.
- Icon: `build/icon-flat.svg` (1024 viewBox), `build/icon.png` (512), `build/icon.icon/` (Icon Composer, bg #141414). Mark: `components/lh-mark.tsx`.

**Decisions (user, 2026-11-15, from mockups).**

1. Fonts A: the desktop fonts (JetBrains Mono, Source Sans 3, CMU Serif), bundled in the app.
2. Light mode A: the desktop Ivory theme. Dark mode is the desktop default theme.
3. The learner's message A: the desktop band with the rail and YOU.
4. Icon A: the desktop icon (`build/icon-flat.svg`) and the mark on the splash (#141414 dark).
5. Inline code as a `View` (2026-11-15, from Simulator screenshots of both): rounded (8), a 1 pt line, the code tint, 12.5 pt mono in 16 pt prose. Accepted limit: one code span cannot break across lines; a span wider than the line is cut.
6. Session header A (2026-11-15, mockups): the title in the title font at 17 pt and the phase label in the iOS bar, the desktop Plan chip (pill, waypoints mark, PLAN) on the right.
7. Stop in the composer (2026-11-15): as on the desktop, the send button is a Stop square while a turn runs and the field is empty; typed text sends a steer. The confirm alert stays. This replaces the header Stop of 2026-11-14.
8. The other slice D screens as in the mockups (2026-11-15): home as the desktop sidebar list (connection as one mono line with a dot, a bordered NEW SESSION button, SESSIONS label, rows with the title in prose and a mono line "state or phase · time ago", pull to refresh), Settings and pairing as desktop settings sections, the Plan list with mono NOW/DONE/NEXT and a yellow current mark (#eab308), the desktop error banner, the braille spinner with a small-caps line.
9. The back button is only the arrow (`headerBackButtonDisplayMode: "minimal"`, user request 2026-11-15).

**Slices and state (2026-11-15).**

- **A. Colors, type and fonts. Done** (`db685a3`). `src/components/ui.tsx`: `Palette` with the desktop tokens (dark default theme, Ivory light, emphasis colors `strong`, `italic`, `code`; `primary` ink buttons; `hover`), `alpha()`, `FONT` (ui JetBrains Mono, prose Source Sans 3, title CMU Serif), `TYPE` (the desktop scale), `LABEL` (11 pt mono, 500, uppercase). Fonts are embedded with the `expo-font` plugin in `app.json` (`@expo-google-fonts/*` and `assets/fonts/cmunbx.ttf` with its OFL): iOS picks the weight and the italic inside a family, so Markdown bold and italic work with no extra code (checked on the Simulator). The Markdown base is the prose font; code is JetBrains Mono; headings weight 900.
- **F. Icon and splash. Checked on the Pro Max (2026-11-15).** The home screen icon is the desktop mark. The splash is the mark on #faf9f5 (light) and #141414 (dark). Note: after an icon or splash change, iOS can show its old launch snapshot (the Expo blue) also after a reinstall: delete `Library/SplashBoard` in the app's data container and restart the Simulator device. The name under the icon is "LearnHarness" (`app.json` `name`, user request 2026-11-15; prebuild renamed the native project to `ios/LearnHarness.xcodeproj`, the bundle identifier is unchanged).
- **B. Transcript. Done, first Simulator look passed** (`db685a3`): the YOU band with the rail, the small-caps labels, the status badge, the option tints, `src/components/confidence-rail.tsx`, folded "Your thinking", "AGENT'S THINKING" folded with the rail.
- **C. Tool rows. Done** (`db685a3`): `src/lib/tool-row.ts` (the desktop `headlineArg` and `outputText`, cut at 2,000 and 8,000 characters, never throws, a failed call shows "The tool failed." and never the raw error). Tests: `tests/design.test.tsx` (14). Note: the desktop shows the card only for read, ls, find, grep, list_sessions and list_propositions, and nothing for other unregistered tools; the phone shows a folded row for every other tool (it cannot draw their own cards yet).
- **D. Other screens. Done** (`2c0c7bb` and the slice D commit). `ui.tsx`: `Spinner` (the desktop braille frames as SVG dots, 80 ms, still with Reduce Motion), `StatusLine`, `ErrorBanner` (danger 50% line, 10% fill), `Section` and `SectionLabel`, `Icon` (SF Symbols through `expo-symbols`), `Button size="sm"`, a tinted `danger` button, `Panel` at radius 16. Session: header A, Plan chip, the composer (rounded-2xl, the only shadow, a 40 x 40 send button with the return mark, the Stop square), THINKING… and the compaction line with the spinner, the error banner. Probe card, Plan sheet list, home (`src/lib/time-ago.ts`, the desktop `timeAgo`), Settings, pairing and new session restyled. Code block background is the app's `codeBg` (the desktop mix in oklab: #0e0e0e dark, #edece8 light; the old values were mixed in sRGB). Note: `Link asChild` drops a `Pressable` style function: use `router.push` where the pressed style matters. Simulator check passed on the Pro Max (light and dark) and the SE (dark): home, Settings, the Not connected banner, the session, the probe card, the code block, the Plan sheet; `npm run e2e:rich` passes on both. Not seen on the Simulator: the running state (spinner and the Stop square); Jest covers it.
- **E. Inline code. Done** (the slice E commit): a `View` in the text (decision 5), moved down 3 pt to center on the line. Screenshots of both forms: `e2e/screenshots/inline-code-*-band-vs-view.png` (not in git).
- Acceptance: screenshots of the same session on the desktop and the phone, side by side. **Approved by the user 2026-11-15** (as they are, with the differences below): `e2e/screenshots/side-by-side/` (`all.png` and one file per row; not in git). Desktop: the fork's `npm run dev` on a copy of the test Mac's data folder, in the built-in browser at 1280 x 860, default dark theme (the test server needs the desktop secret header, so a browser cannot open it directly; the dev server and the test Mac share the `.next/dev` lock). Phone: the Pro Max in dark mode, `npm run e2e:rich` and one screenshot at the end. Differences seen: the failed Mermaid card (the desktop uses a red-tinted box with a small Retry; the phone has red text and a filled Try again), the gray fill behind Mermaid edge labels on the phone, and the plan divider text ("PLANNING" on the desktop, "PLAN · 2 STEPS" on the phone).
- Seen on the Pro Max (2026-11-15): light (Ivory) and dark (default) both look like the desktop; `npm run e2e:rich` still passes.

## 19 Visual and demo artifacts `todo`

Blocked by: 05. Split from issue 05 (user decision 2026-11-14).

- Visual (SVG) and demo artifacts through `POST /api/chats/:id/artifact-ui` (the gateway allows it) in a sandboxed WebView inside the lesson.
- Until this issue is done, an artifact shows as a placeholder row: "Interactive demo. Open it on the Mac."
- Needs its own security review before code: the sandbox, no network, no access to the device token or the pinned fetch, no navigation out of the WebView.
- List the error states here before the code (`AGENTS.md`, "Error states").
  Acceptance: a scripted lesson with one SVG artifact and one demo artifact renders on the Simulator; each error state has a test.
- Status (2026-11-23): `in progress`, PR #11 (branch `feat/19-artifacts`, not merged). Security review: `docs/reviews/2026-11-23-artifact-sandbox.md`.
  - Done (rebased on master `b184c36`, head `e02e7ea`; CI passed): phone `aec810e` (the artifact rows, figure, demo card and sheet, invert switch, photo figure, error states 1 to 12) and `129b25d` (the demo runs in `<iframe sandbox="allow-scripts" srcdoc>`; an automated review found that a child frame undoes the JS lock). Fork `f244dc4` on `mobile/phone-access` (pushed to `fork`): the gateway allows `GET /api/chats/:id/images/<64 hex>`. Jest 1023 of 1023 after the rebase. The decision is D-018 (issue 09 took D-017).
  - Next: (1) DONE: `LH_E2E_ARTIFACTS=1` in `scripts/e2e-mac.ts` (new lines only; the main session agreed). It makes the session "Artifacts check" through the desktop API and fills it: a figure, the slider demo, a photo figure (`imageSnapshots` with an 8 by 8 PNG), a jsDelivr demo, a blocked-host demo, a failed demo and the canary demo. A TCP and a UDP canary server on 127.0.0.1 count each hit; `GET /canary` on the control server gives the counts. (2) DONE: the flow `e2e/artifacts.yaml` and `e2e/scripts/canary.js` (run: `LH_E2E_ARTIFACTS=1 npm run e2e:mac`, then `sh scripts/e2e-test.sh e2e/artifacts.yaml`). Run 2026-11-23: passes on the SE (dark) and the Pro Max (light) with a new dev build (the old dev builds had no `expo-sqlite`). Canary: no UDP hit; TCP hits only from a script click on a `target="_blank"` link (WebKit connects to the host before the app refuses the window; review section 8). The user must accept or block this host-name channel. The main session adds the suite line `artifacts|e2e/artifacts.yaml|LH_E2E_ARTIFACTS=1` to `scripts/e2e-suite.sh`. (3) When the main session releases the e2e lock (it says when): run it on the SE (dark) and the Pro Max (light); record the canary result in the review, section 8, and turn each **[memory]** claim that it proves into **[test]**. (4) After the merge, the main session runs the whole Maestro suite again (the `WebIsland` change also touches the math and Mermaid islands).
- Decisions (user, 2026-11-23, after the mockups; D-018): layout B (the figure in the lesson; the demo as a still card with "Run demo" that opens a sheet); scripts, style sheets and fonts from 3 CDN hosts (`cdn.jsdelivr.net`, `unpkg.com`, `cdnjs.cloudflare.com`), every other source blocked; the SVG in a WebView, only near the screen; open `GET /api/chats/:id/images/:snapshotId` in the fork's gateway now.
- Found in the review: the artifact is not in `artifact-ui`. It is a steer message (`data-subagent-artifact` part, fork `src/core/view.ts`). `artifact-ui` saves only the invert switch. Today the phone shows the steer's text for the teacher model as a learner bubble.

**Error states (2026-11-23, before the code).** Each one has a message and a test. Raw page, model or server text never shows.

| #   | State                                                                                 | What the learner sees                                                                                                                                                                            | Test plan                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The result has a bad shape (no `svg` or `html` string, no `title`)                    | "This figure could not be shown." or "This demo could not be shown."                                                                                                                             | Unit test on the row model with 5 bad shapes; screen test with one.                                                                                                                                               |
| 2   | The sub-agent failed (empty `svg` or `html`)                                          | "Figure · failed" or "Interactive demo · failed" and "The figure could not be drawn." or "The demo could not be built." The model's `notes` do not show.                                         | Unit test; screen test that the `notes` text is not on screen.                                                                                                                                                    |
| 3   | Too large (demo over 2 MB, SVG over 1 MB)                                             | "This demo is too large for the phone. Open it on the Mac." No WebView starts.                                                                                                                   | Unit test at the limit and one byte over; screen test counts no WebView.                                                                                                                                          |
| 4   | The demo throws (`error` message from the page)                                       | "This demo has an error." and a "Send to teacher" button. The button sends a fixed sentence and the error text (at most 500 characters, control characters removed). The raw text does not show. | Screen test: a page error message, the text not on screen, the tap sends the cleaned text once; a send failure shows `describeError`.                                                                             |
| 5   | The WebView process stops                                                             | One reload. After a second stop: "This demo stopped. Try again." with a Try again button.                                                                                                        | Screen test with the stand-in WebView: one stop reloads, two stops show the message, Try again loads again.                                                                                                       |
| 6   | No height in 3 s                                                                      | The card keeps 360 pt (the desktop default) and the page scrolls inside it.                                                                                                                      | Screen test with fake timers.                                                                                                                                                                                     |
| 7   | The invert switch cannot be saved (no connection, 404, 400, 5xx)                      | The switch goes back, and "Could not save the switch." shows under the card.                                                                                                                     | Screen test with the fake Mac: each refusal; the switch goes back; no server text.                                                                                                                                |
| 8   | The page tries to load or open anything                                               | Nothing happens (refused).                                                                                                                                                                       | Unit test of the load rule (`about:blank` top frame only, frames refused); a test pins `originWhitelist`, `onOpenWindow`, `mediaCapturePermissionGrantType="deny"`; the Simulator canary test (review section 8). |
| 9   | The demo loads a script or style sheet from a host that is not one of the 3 CDN hosts | "This demo needs a file from the internet that the phone blocks. Open it on the Mac." No WebView starts.                                                                                         | Unit test of the detector: `script src`, `import` from a URL, `link` to a style sheet, each on an allowed and a blocked host; no false hit on a URL in text.                                                      |
| 10  | The photo of a photo figure cannot load (no connection, 404, a bad answer)            | "Loading image…" while it loads, then "The image could not be loaded."                                                                                                                           | Screen test with the fake Mac: 404, a bad `mimeType`, a bad width, a lost connection.                                                                                                                             |
| 11  | An unknown artifact kind (a new kind on the Mac)                                      | "This result can only be shown on the Mac." The steer text does not show as a learner bubble.                                                                                                    | Unit test with `kind: "future"`.                                                                                                                                                                                  |
| 12  | A message from the page with a bad shape or extra keys                                | Ignored.                                                                                                                                                                                         | Unit test of the message parser.                                                                                                                                                                                  |

## 23 App Store release (first version of the OrbiTutor iPhone app) `todo`

User request 2026-11-24: publish the iPhone app on the App Store. Build on the plan above. This issue does not change the scope or the status of any other issue. Where an issue already plans a step, this issue links to it and adds only the release note.

Blocked by: 22 phases C (PR #14, fork PR #2, not merged), D (icons), E and F (rename), B2 (website, PR #16, not merged) and G (repo rename). Also blocked by the Apple Developer Program enrollment and by the decisions below (mainly R1 and R2).

### User decisions (2026-11-24)

- Account Holder: the GitHub Apple ID. Enroll as an individual now. Convert to an organization later, when a company exists.
- The app signs today with the free Personal Team `52B7323R6Q` of the personal Apple ID (`app.json` `ios.appleTeamId`, `docs/SETUP.md` step 4). After the enrollment, the team id changes to the new paid team (step U2 below). Do not change it before then.
- Do not put the user's email addresses in the repo.

### Facts (checked on 2026-11-24 unless marked "from memory")

Apple Developer Program and App Store Connect:

- The membership costs 99 USD for each membership year. An individual needs two-factor authentication and a legal name. The legal name is the seller name on the App Store; an alias or a nickname delays the enrollment. Source: https://developer.apple.com/programs/enroll/
- Individual to organization: Apple asks for a request ("please submit a request"). It needs a legal entity (no DBAs) and a D-U-N-S number. The page does not say that the apps stay with the account. Source: https://developer.apple.com/help/account/membership/updating-your-account-information
- An app transfer to another account is possible only after the app has at least one version released on the App Store. TestFlight must be off first. Source: https://developer.apple.com/help/app-store-connect/transfer-an-app/app-transfer-criteria and https://developer.apple.com/help/app-store-connect/transfer-an-app/overview-of-app-transfer (both read partly as a summary)
- The membership includes Developer ID ("receive an Apple-verified Developer ID"). Notarization is for software outside the Mac App Store. Source: https://developer.apple.com/programs/whats-included/ and https://developer.apple.com/developer-id/
- The app name has 2 to 30 characters. Source: https://developer.apple.com/help/app-store-connect/reference/app-information/
- A privacy policy URL is required for iOS apps. Source: the same page.
- The bundle id cannot change after the first build upload. From memory, not found on Apple's pages on 2026-11-24 (checked: add-a-new-app, register-an-app-id). Treat it as permanent.
- Screenshots: at least one iPhone screenshot set for the "iPhone with Dynamic Island (medium display)" size, portrait 1179 × 2556 or 1206 × 2622. The large display set is required in some cases. Source: https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/ (read as a summary; check the exact sizes on the page before the screenshots).
- Age ratings: 4+, 9+, 13+, 16+, 18+ and Unrated. An Unrated app cannot be published. Source: https://developer.apple.com/help/app-store-connect/reference/age-ratings-values-and-definitions/
- App privacy details: data is "collected" when it leaves the device in a way that the developer or its partners can access. Data that the app processes only on the device is not collected. Source: https://developer.apple.com/app-store/app-privacy-details/
- Export compliance: App Store Connect asks about encryption for each build. Apple's overview lists "Standard encryption algorithms" and the operating system's crypto as cases that need a determination. Thus "HTTPS only, so exempt" is not confirmed. Source: https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance/ (read as a summary). The key `ITSAppUsesNonExemptEncryption` is from memory: the Apple documentation page did not load.
- TestFlight: up to 100 internal testers (team members) and up to 10,000 external testers. The first build for external testers needs App Review. Source: https://developer.apple.com/testflight/

App Review Guidelines (https://developer.apple.com/app-store/review/guidelines/):

- 2.1(a): an app with a login must include demo account information. A built-in demo mode in place of a demo account needs "prior approval by Apple". The back-end service must be live during the review.
- "Before You Submit": give "either an active demo account or fully-featured demo mode", and any other hardware or resources that the review needs, for example "a sample QR code".
- 4.2.3(i): "Your app should work on its own without requiring installation of another app to function." Read as a summary of the page, not verbatim: check the exact text before you rely on it.
- 4.2.7 (remote desktop clients, summary): a client may connect only to a host device that the user owns, on a local network. OrbiTutor is not a remote desktop client, but App Review can compare it to one.
- 5.1.1(i) (summary): the privacy policy link must be in App Store Connect and also inside the app, easy to find.
- No guideline mentions a companion app for a Mac, a demo video for the review, open source or the GPL. The App Review page (https://developer.apple.com/app-store/review/) did not load, so it is not known if App Review accepts a demo video. From memory, a video link in the review notes is common, but it does not replace a working review path.

Expo and EAS (SDK 58):

- `eas build:configure` makes `eas.json` with the profiles `development`, `preview` and `production`. Source: https://docs.expo.dev/build/eas-json.md
- An App Store build needs a paid membership. `eas build --platform ios --profile production`, then `eas submit --platform ios`. `submit.production.ios.ascAppId` in `eas.json` is the "Apple ID" of the app in App Store Connect. Source: https://docs.expo.dev/submit/ios.md and https://docs.expo.dev/deploy/build-project.md
- EAS can make and keep the distribution certificate and the provisioning profile (sign-in with the paid membership). Source: https://docs.expo.dev/app-signing/managed-credentials.md
- Versions: `"cli": { "appVersionSource": "remote" }` and `"autoIncrement": true` on the `production` profile is the recommended setup. Source: https://docs.expo.dev/build-reference/app-versions.md
- `eas build --local` runs the build on this Mac (needs Xcode, fastlane and CocoaPods). Source: https://docs.expo.dev/build-reference/local-builds.md. The free plan has 15 iOS cloud builds and "up to 1" macOS build at a time. Source: https://expo.dev/pricing
- `ios.config.usesNonExemptEncryption` sets `ITSAppUsesNonExemptEncryption`. `ios.privacyManifests` adds to `PrivacyInfo.xcprivacy`. Source: https://docs.expo.dev/versions/latest/config/app.md and https://docs.expo.dev/guides/apple-privacy.md
- The project has a local Swift module (`modules/pinned-fetch`, `modules/dictation`). The EAS build must run the prebuild with these modules. Check this with the first `preview` build.

Network calls in the app (code read on 2026-11-24, `a76325c`), for the privacy labels:

- The paired Mac only, through the pinned fetch (`src/lib/pairing.ts`, `modules/pinned-fetch`). The developer has no server.
- Deepgram (`api.deepgram.com`), only when the user picks Deepgram dictation. The Mac gives the token from the user's own key (`src/lib/dictation-deepgram.ts`). On-device dictation is the default.
- Demo artifacts can load scripts from `cdn.jsdelivr.net`, `unpkg.com` and `cdnjs.cloudflare.com` (`src/lib/artifacts.ts`, issue 19).
- Links open in the browser (`src/lib/open-link.ts`), for example the ChatGPT usage page.
- No analytics, no crash reporting, no `expo-updates`, no ads, no tracking. Fonts are in the app.

### Risks to settle first

R1. The AGPL and the App Store. The phone app includes LearnHarness code (copyright Amos Blomqvist, AGPL-3.0-only) through `../learnharness` (`metro.config.js`, `src/lib/shared.ts`). From memory, not legal advice: many people see the App Store terms as in conflict with the GPL family. The FSF wrote in 2010 that an App Store copy of GNU Go was "not in compliance with the GNU GPL" (https://www.fsf.org/news/2010-05-app-store-compliance). VLC left the App Store in 2011 (from memory, not checked). The safe step is a written permission from Amos Blomqvist: an additional permission (AGPL section 7) for App Store and TestFlight distribution. Draft: `docs/reviews/2026-11-24-app-store-exception-request.md`. The user sends it. Code that only the user wrote can get the same permission from the user.

R2. The iPhone app needs the Mac app. App Store users need an OrbiTutor Mac build that is signed with Developer ID and notarized, on GitHub Releases (today the fork build is not signed, `docs/SETUP.md` step 1). App Review has no paired Mac. Guideline 4.2.3(i) and 2.1(a) make this the largest review risk. See decision D4.

### Steps for the user (Claude does not do these)

- U1. Enroll in the Apple Developer Program as an individual with the GitHub Apple ID. Pay 99 USD.
- U2. `done` (2026-12-02): the paid team id is `52B7323R6Q` (Apple kept the Personal Team id), set in `ios.appleTeamId`. After the enrollment, give the new team id. Then a session changes `ios.appleTeamId` in `app.json`, runs `npx expo prebuild --platform ios --no-install`, and updates `docs/SETUP.md` step 4 and the "Free Apple ID" section.
- U3. Register `orbitutor.com` at Cloudflare Registrar (issue 22, "Domains"). Do not register `orbitutor.ai` now (decision D11).
- U4. Make the Cloudflare account and approve the website deploy (PR #16, `docs/WEBSITE.md` "Proposed host").
- U5. Choose the copyright name in the website footer.
- U6. Send the permission request to Amos Blomqvist (R1), and keep the answer.
- U7. In App Store Connect: make the app record, fill in the agreements, tax and banking forms (from memory, a free app needs only the free apps agreement), the age rating questionnaire, the privacy labels and the export compliance answers.
- U8. Submit the build for review.

### Checklist (release work, after the decisions)

1. Name and ids: the bundle id `com.orbitutor.app` (D2) and the URL scheme (D3) go in with issue 22 phase F. Check that the name "OrbiTutor" is free when you make the App Store Connect record (the 30-character limit is not a problem).
2. Texts: the camera, microphone and local network texts in `app.json` still say "LearnHarness". Issue 22 phase F renames them. Release note: App Review reads these texts, so each must say why the app needs the access.
3. Icons: issue 22 phase D. Release note: the App Store icon is 1024 × 1024 with no transparency (from memory, check before the upload).
4. `eas.json`: run `eas build:configure`, keep the three profiles, set `appVersionSource` to `remote` and `autoIncrement` on `production`. Add `submit.production.ios.ascAppId` after U7. Set `ios.config.usesNonExemptEncryption` after D6.
5. Privacy manifest: add `ios.privacyManifests` for the APIs that the app and its modules use (for example `UserDefaults`), and check the build's `PrivacyInfo.xcprivacy`.
6. In-app privacy link (guideline 5.1.1): a Settings row that opens the privacy policy page. This is app code: list its error states before the code (`AGENTS.md`).
7. Website pages (on top of PR #16): `privacy.html` (what the app sends and where, from the network list above) and `support.html` (contact, the setup guide, the Mac app download). Keep `docs/WEBSITE.md` rules: no store link before the listing exists.
8. The Mac app (R2): a Developer ID signed and notarized OrbiTutor Mac build on GitHub Releases. This is fork work after issue 22 phase E. From memory: only the Account Holder can make a Developer ID certificate.
9. The review path (D4): the chosen path, the review notes, and a short demo video made with test data only (`docs/WEBSITE.md` "Demos").
10. Store listing: subtitle, description, keywords, support URL, privacy URL, category (Education), screenshots in the sizes above (Simulator, golden test data only, never the user's real courses).
11. TestFlight: internal testers first (the user's own devices). Then external testers, which needs App Review of the first external build.
12. App Review: submit, answer questions, release.

### Decisions for the user

- D1 (R1). AGPL: send the permission request to Amos Blomqvist before any TestFlight or App Store upload? Options: (a) send it and wait for a yes (recommended); (b) ship without it (legal risk, from memory); (c) keep the app off the App Store and use personal builds only (`docs/SETUP.md`). Ask a lawyer if the answer is not clear.
- D2. The bundle id. DECIDED (user, 2026-11-25): **`com.orbitutor.app`**. Issue 22 plans `dev.local.orbitutormobile`, but `local` is not a domain that the user owns, and the bundle id is permanent after the first upload. Issue 22 is not changed here: phase F uses `com.orbitutor.app` in place of `dev.local.orbitutormobile`. The App ID is registered on the paid team after the enrollment (U1). The `docs/SETUP.md` problem row about `dev.local.learnharnessmobile` changes with phase F.
- D3. The URL scheme. Issue 22 plans a new scheme. Choose it together with D2 (for example `orbitutor`). Used in phase F: `orbitutor` (the recommendation in the phase F plan, which the user approved on 2026-12-01).
- D4 (R2). The review path without a Mac. Options:
  - (a) A demo mode in the app with recorded test lessons (the golden data). Guideline 2.1(a) says a demo mode in place of a demo account needs Apple's prior approval; "Before You Submit" accepts a "fully-featured demo mode". This is new app code and a new issue after this plan.
  - (b) A review Mac that App Review can reach: issue 14 (cloud host) plans the fork in Docker behind `tailscale serve`. App Review cannot join a tailnet, so this needs a public HTTPS address and a pairing payload in the review notes. This changes the security model of D-003 and needs its own decision.
  - (c) The review notes, a demo video and a sample QR code only. This has the highest risk of a 4.2.3(i) or 2.1 rejection.
  - (d) Wait for issue 12 (mode 3, the engine on the phone). Then the app works alone. This is far in the plan order.
- D5. Version 1 scope. These issues are open (status as listed above, not changed here). Which must ship in version 1?
  - 07 Dictation `doing`
  - 08 Graph list, cost and context `doing`
  - 09 Local store and outbox `todo` (PR #10 is merged; the status line is not changed here)
  - 10 Sync `todo`, 11 Mode switch `todo`, 12 Mode 3 engine `todo`, 13 Export `todo`, 14 Cloud host `todo`
  - 16 ChatGPT sign-in test `todo`
  - 19 Visual and demo artifacts `todo` (PR #11 is merged; the status line is not changed here)
  - 21 Performance `todo`
  - 22 Rebrand `todo` (phases C to G are blockers of this issue)
  - Choppy load of a large session (bug) `todo`
  - Desktop fork upstream v0.7.0 `doing`
- D6. Export compliance. The app uses HTTPS (URLSession) and a SHA-256 certificate pin. No own encryption. Apple's page does not confirm an exemption for this. Answer the App Store Connect questions with the facts, and set `usesNonExemptEncryption` from that answer.
- D7. Privacy labels. The developer gets no data. Deepgram (the user's own key, opt-in) and the CDNs of demo artifacts get data from the device. Recommended answer: "Data Not Collected", with the privacy policy naming Deepgram and the CDNs. The user confirms, because the label is the user's legal statement.
- D8. Builds: EAS cloud builds (15 free iOS builds for each month on the free plan, from expo.dev/pricing) or local builds on this Intel Mac (`eas build --local`, or `xcodebuild` and an upload). Both need the paid team.
- D9. iPad: the app is iPhone only today (`requireFullScreen`, no `supportsTablet`). Keep iPhone only for version 1?
- D10. The seller name: an individual account shows the legal name on the App Store. Accept this for version 1 (the user chose the individual account)?
- D11. The domains. DECIDED (user, 2026-11-29): register only `orbitutor.com`, at Cloudflare Registrar. Defer `orbitutor.ai` (about 160 USD a year at Cloudflare). Both domains were still free on 2026-11-29 (WHOIS). Issue 22 records the same decision (PR #16, `530964b`).

### Error states (for the release work that changes app code)

- Steps 6 and D4(a) change app code. List their error states in their own issues before the code (for example: the privacy page does not open, no browser, the demo data fails to load).

## 24 Early beta on TestFlight (OrbiTutor 0.9.0) `doing`

User decision 2026-12-01: release an early beta with the base functionality (mode 1, Mac remote) to real testers for feedback. Do not wait for all features. This issue answers issue 23 D5 for the beta only; version 1 on the App Store stays open.

Scope:

- A. **Coming soon.** Settings shows a "Where lessons run" section for every learner (not only in the developer section). "Mac remote" is the mode in use. "On phone" (lessons on the phone, with Sign in with ChatGPT, issues 12 and 16) and "Cloud host" (issue 14) show a "Coming soon" label and cannot be selected. Their flags stay off. Mockup first, then the user approves.
- B. **Dictation (07).** On-device dictation is done. The Deepgram check needs the user's Deepgram key. If no key is available before the beta, Deepgram shows "Coming soon" too.
  - `done` (2026-12-02). The user put a Deepgram key in OrbiTutor on the Mac (Settings, Keys, Dictation). Deepgram dictation works on the iPhone (Release build of `com.orbitutor.app`, paid team) and on the Mac.
  - The key needs the Member role in the Deepgram console. A default key gives `/v1/auth/grant` 403 "Insufficient permissions" (Deepgram token-based auth docs).
  - The Mac: the installed OrbiTutor 0.8.0 was not signed, so macOS never asked for the microphone and gave the app silent audio (no prompt, no row in Privacy, Microphone). Fix: the user made a Developer ID Application certificate (team `52B7323R6Q`, website with a CSR; Xcode refused with "account holder"). Main re-signed the installed app with `@electron/osx-sign` (hardened runtime, `build/entitlements.mac.plist`). Not notarized (`spctl`: "Unnotarized Developer ID"); it opens on this Mac because it has no quarantine flag. Backup: `~/Development/learnharness-app-backups/2026-12-02-before-orbitutor-resign`. Then macOS asked for the microphone, and dictation works.
  - Follow-ups (fork, desktop): the desktop shows "listening" while the microphone gives only silence; it must warn when no signal comes. The desktop shows raw Deepgram error text (for example the 403 body); give a clear message.
- C. **Graph (08).** Finish slice C (canvas) and slice G (checks). `done`
  - `done` in the docs (2026-12-02). Slices C (#2 to #5) and G (#12, `a4d29c7`) are on master, so issue 08 is `done`. The iPhone has the Release build of master `403cc0e` (`com.orbitutor.app`, build 42).
  - Not beta blockers, moved to issue 21: the node labels are the largest draw cost when zoomed in, and some frames of 58 to 67 ms are not explained (slice C frame rate check).
  - Graph tab check on the iPhone by the user (2026-12-02, real graph): all good (pinch, pan, fit, node sheet and Open, search, Chains with sort and sheet, cost).
- D. **Performance (21).** The parked steps of 2026-11-18: the longer WebKit process count, a limit on islands that mount at the same time, and a profile of the 2.1 s reveal. Measure on the user's iPhone.
  - Measured 2026-12-02 on the iPhone (iOS 27.2.1, over Wi-Fi; the iPhone port is broken), see `perf/results/2026-12-02-iphone-scroll-and-reveal.md`. User rule: measure first, fix only with proof of harm.
  - WebKit count: about 12 processes on the list, no growth with each open. A cache, not a leak: the leak finding is closed.
  - Island limit: NOT needed. No memory stop (no `JetsamEvent` report) in two long scrolls. No proof of harm.
  - Reveal (2.36 s, longest session): the JS thread is busy 95% (React render and app code 1.4 s, Yoga and text measure 0.6 s, GC 0.15 s). The islands are not part of it. A Hermes profile is necessary to name the JS functions.
  - New finding, proven harm: a long scroll up stutters more with each loaded page (the user felt it; the phone was not hot at the worst part). Memory grows 0.46 to 1.1 GB. The main thread is 55 to 58% busy, about 70% of it in the React Native view walk `updateClippedSubviewsWithClipRect`. Cause: the paged transcript adds 30 rows at once at the page edge and never removes far rows.
  - User decision (2026-12-02): fix A, a sliding window with idle prefetch, in measured steps. Not B (FlashList v2): it builds each row while the user scrolls, and one rich row costs about 50 to 100 ms of JS.
    1. Stop the view walk only, then measure the same scroll. Expected: the main thread load and the late frames in the middle of the scroll fall; the page edge stutter stays.
    2. The sliding window (about 3 pages mounted, far rows as blocks of the same height) and the idle prefetch (older rows built a few at a time before the user reaches the top). Expected: the page edge stutter and the memory growth go.
    3. Later, not for the beta: cheaper rows (each text is parsed for Markdown up to 4 times).
       If a step does not give the expected numbers, stop and look again.
  - **User decision (2026-12-03): set aside for the beta.** Some lag in a very long scroll is acceptable, because few users go that far. The custom sliding window is NOT merged. It measured better (fewer long pauses), but the text and the scroll bar jumped near the top. The cause of the jumps is not proven. Reference: local branch `perf/24-d-sliding-window` (`ebc51c1`).
  - **Next version: the standard list.** Use FlashList v2 as the scroll window, with one item for each Markdown block. Draw each formula and diagram once and save it as a picture with a known size. Prepare older text in pages, and parse each text once. The parked start is on the local branch `spike/24-d-standard-list` (`b1b2236`): the item splitter and its tests. The list is not connected to the session screen. Test it with the same long scroll on the iPhone.
- E. **Release.**
  - The paid Team ID in `ios.appleTeamId` (`52B7323R6Q`, set 2026-12-02), then the first TestFlight build for internal testers (no Apple review).
  - Uploaded 2026-12-03: build 0.9.0 (52) from the tag `v0.9.0`. The app record, the explicit App ID and the Apple Distribution certificate exist.
  - Apple's warning: from April 2027, uploads need the iOS 27 SDK (Xcode 27).
  - External testers need Beta App Review and the R1 permission (issue 23 D1) first.
  - Feedback: TestFlight feedback (a screenshot and a comment) for the first beta.
  - Mode 1 needs the OrbiTutor desktop app on each tester's Mac. The beta needs a desktop build that testers can install (Developer ID signing and notarization with the paid account). The Developer ID Application certificate exists (2026-12-02). Notarization still needs a notary profile (`LH_NOTARY`, an app-specific password), and the fork's `electron-builder.yml` builds arm64 only: the user's Mac is Intel.
  - Version: `release-as` is `0.9.0`, so the first phone release is the beta build. Release PR #40 replaces #23.
  - Upload details: `ios.privacyManifests` in `app.json` has the API reasons of the app and the Expo libraries (`tests/app-identity.test.ts` checks them). `expo-secure-store` links the Face ID code, so the Face ID text stays and names OrbiTutor. No code asks for Face ID.
  - Encryption facts (issue 23 D6): the app uses the HTTPS of iOS and SHA-256 hashes (`@noble/hashes`, the certificate pin, file names). It has no encryption code of its own. `usesNonExemptEncryption` is not set until the user answers.

Error states (part A): none new. A "Coming soon" row has no action. A tap on it does nothing and shows no error. VoiceOver reads "On phone, coming soon, not available".

## 25 Pairing with "Allow" on the Mac (desktop protocol 3) `doing`

The 2026-12-03 security review of the desktop gateway (fork PR cnovelles/learnharness#15) added a confirmation step: the Mac asks "Allow <phone>?" before it gives a token. The owner chose a poll design, like the OAuth device flow (RFC 8628). The QR payload says `"lh": 3`.

Flow:

1. `POST /phone/v1/pair` with the code. A right code gets 202 `{status: "pending", pairingId, pollAfterMs, expiresInMs, protocol: 3}`. The code is spent.
2. The phone polls `GET /phone/v1/pair/<pairingId>` (no token) at the same address, every `pollAfterMs`. 202 means "not answered yet". 200 carries the token one time.

Phone scope:

- Accept `lh: 2` (the old flow: the POST answers 200 with the token) and `lh: 3`. The phone app ships before the 0.9.0 desktop, so no user sees "update the app" in normal use.
- Each request keeps the 4 s timeout. The whole wait stops at `expiresInMs` plus 10 s.
- While the phone polls, the pairing screen shows "Confirm on the Mac: click Allow." and a Cancel button (owner decision, 2026-12-03).

Error states (each has a test in `tests/pairing.test.ts`, `tests/connection-monitor.test.ts` or `tests/app-pairing.test.tsx`):

| State                                                                                        | Text on the phone                                                                                          |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A QR code from another protocol (`lh` not 2 or 3)                                            | "This pairing code is from a different OrbiTutor version. Update the app on the Mac and on the phone."     |
| 401: wrong or expired code                                                                   | "The pairing code is not valid or has expired. Show a new QR code on the Mac."                             |
| 429: too many wrong codes from this phone                                                    | "Too many wrong pairing codes came from this phone. Show a new QR code on the Mac."                        |
| 403: "Don't Allow" on the Mac                                                                | "The Mac did not allow this phone. Show a new QR code on the Mac to try again."                            |
| 408: no one answered on the Mac in time                                                      | "No one allowed this phone on the Mac in time. Show a new QR code on the Mac, and then try again."         |
| 500: the Mac could not show the prompt                                                       | "The Mac could not ask you to allow this phone. Show a new QR code on the Mac, and then try again."        |
| 404: the Mac no longer knows the pairing (no poll for 20 s, or the result was not collected) | "This pairing ended on the Mac. Show a new QR code on the Mac, and then try again."                        |
| A network error or a timeout on one poll                                                     | Not final. The phone polls again.                                                                          |
| No final answer before `expiresInMs` plus 10 s                                               | "The Mac stopped answering. Show a new QR code on the Mac, and then try again."                            |
| A 202 without a valid `pairingId`, or a 200 without a token                                  | "The Mac sent an invalid pairing answer."                                                                  |
| An answer with another protocol number                                                       | "The Mac runs a different phone protocol version."                                                         |
| Any other status                                                                             | "The Mac refused the pairing. Show a new QR code on the Mac, and then try again."                          |
| Cancel on the phone                                                                          | No error. The polls stop, and the screen is ready for a new QR code. The Mac closes its prompt after 20 s. |

The phone never shows the server's `error` text. A poll goes only to the address that answered the POST, through the pinned fetch, so the `pairingId` never goes to a server with another certificate.

## 26 iPhone pairing with Windows and Linux `doing`

User decisions (2026-12-03): Windows pairing comes in the next release. The Phone Access button is in Settings, General. The texts say "computer", not "Mac".

- Desktop #21 (`feat/windows-phone-access`): Tailscale detection on Windows and Linux, the Phone Access button, the firewall help and the texts. The required checks pass. Not merged.
- Phone #47 (`feat/any-computer`): the texts. The mode "Mac remote" is now "On computer". Not merged. The Maestro flows were not run.
- Windows test app: the manual run 47265676789 of the workflow "Desktop release" in `cnovelles/orbitutor` (artifact `orbitutor-windows-x64`, kept for 7 days, never published).

Check on a real Windows PC before the merge:

1. Settings, General, Phone Access opens the window.
2. Pair the iPhone over Wi-Fi: trust the network, allow the firewall question, click Allow.
3. Pair over Tailscale. The address list must say "Tailscale".
4. Open a session on the iPhone and send a message.

Error state: the window cannot open. Settings shows "Phone Access could not open. Restart OrbiTutor, and then try again."
