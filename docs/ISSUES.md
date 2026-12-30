# Open issues (local list)

The owner's GitHub account can read this repo but cannot open issues in it. Thus the issues for the monorepo setup are kept here. Move each one to GitHub issues when there is write access, and delete it here.

## Q1. One-time quality audit

The monorepo has the quality checks now (`AGENTS.md`, "Limits" and "Mutation testing"). It has no baseline for its existing code yet. Do the audit once; do not fix everything in one PR.

Acceptance criteria:

1. `docs/AUDIT-<date>.md` records:
   - the mutation score of each `packages/core` module (the owner starts it in his own terminal: `mutate-changed --owner-approved --full`);
   - the line and branch coverage of each workspace;
   - the import cycles and the long and complex files (from `scripts/quality/limits-baseline.json`: 3 cycles, 46 files over 500 lines, 9 files over complexity 20 on 2026-12-21);
   - the copied blocks of code (for example with `jscpd`), mainly between `apps/mobile` and `apps/desktop`;
   - the flaky tests (each suite 3 times).
2. The surviving mutants are sorted by risk: keys and sign-in, learner data, lesson logic and sync first; UI text and logs last. Harmless mutants are marked "not useful".
3. One issue in this file for each high-risk module with weak tests. Each issue lists the mutants to kill.
4. One ADR in `docs/adr/` for each large decision that the code already depends on (for example: the package layout, the phone gateway's trust model, the per-user encryption of the web app).

Known first finding: `packages/core/src/fuzzy.ts` has a mutation score of 75.6 %. No test checks the +50 bonus for a whole-query match (10 surviving mutants on line 36).

## Q2. Evals for the agent setup

Waits for the owner's cost limit. Do not start before the owner gives it.

A change to `AGENTS.md`, an agent in `.claude/agents/`, a skill or a hook must beat a baseline run by more than the run-to-run noise. This issue sets up those runs.

Acceptance criteria:

1. The owner gives a cost limit for one eval run and for each month.
2. A review eval: `/eval-builder` on past bug-fix commits of the monorepo (and of the old desktop and phone repos, ported by patch). It measures whether `reviewer` and `security-auditor` find the known bug when given the change that added it.
3. A hook eval: the read-only hook tests (`node --test .claude/hooks/`) stay the check for the hook. Add a case for each bypass found later.
4. Each run is repeated at least 3 times. The report gives the mean, the range and the cost.
5. `docs/PRD.md` "Decisions" says when an eval run is required.

## Q3. Required check and branch protection

Needs an owner of the repo.

1. Make `CI passed` the one required status check for `main`. It fails when any CI job fails or is cancelled, and it passes when a path filter skips a job.
2. Require a PR for each change to `main`.
3. Done (2026-12-21): the first CI run (PR #34) measured the web bundle on Linux at 3,901.1 KB, under the 3,910 KB budget.

## L. Learning features (spaced practice, streak, step card, onboarding)

The design is `docs/practice/PLAN.md` (agreed with the owner 2026-12-21). The data decision is ADR 0003. Each slice is vertical: it changes the desktop, the web app and the phone together (owner decision), and it is one branch and one PR. Build them in this order. Before code, each slice lists its error states (PLAN.md section 6) and gives each one a message and a test. Pure logic in `packages/core` passes `npm run quality:mutate`.

### L1. Step completion and the strength ring

State: PR #40 (`feat/l1-strength-ring`, 2026-12-22), ready for the merge. Mutation score of the core files 98.09 % (the survivors are equivalent). The validator passed the desktop. The phone criteria 5 and 6 passed in the Simulator (iPhone 17, paired with a test computer). Replay time: ADR 0003 amendment.

1. `packages/core`: FSRS (check that `ts-fsrs` bundles with Metro; else write the formulas), the grade map, the replay of the ledger, the 4 levels and the due text. Mutation tested.
2. `packages/server`: the review ledger store (desktop file, interface for the web app), `completed` events at the end of a turn that moves past a step, and the one-time backfill for old lessons.
3. `apps/web`: the `practice_reviews` table and migration.
4. Route `GET /api/practice/steps?lesson=`, on the phone gateway allow list (run `security-auditor`).
5. Desktop, web and phone: each complete step in the plan view shows its ring ("New", due tomorrow).
6. Measure the replay time for 10,000 ledger lines (ADR 0003).

Done when: a lesson that moves past a step shows the "New" ring on that step in all three apps, and old lessons show rings after the backfill.

Error states (each has a test):

| State | Behaviour |
| --- | --- |
| Ledger missing or empty | No events. The backfill writes the old lessons' events. |
| Broken ledger line or row | Skipped and logged; the good lines give their steps. |
| Last ledger line cut | The next append starts a new line. |
| Ledger cannot be read | `500 "The practice data could not be read."`; the phone says "The computer could not read the practice data. Try again later." |
| Ledger write fails at the end of a turn | Logged; the turn is saved. The next turn writes the missing events. |
| A lesson cannot be read during the backfill | Logged and skipped; the backfill finishes. |
| The backfill cannot be written | Logged; the route answers from the ledger as it is and tries again at the next read. |
| Plan changed (step not in the plan) | The step keeps its lines and shows no ring. |
| Lesson deleted | `404 "The lesson does not exist."`; the lines stay. |
| Bad or missing lesson id | `400 "The lesson id is missing or not valid."` |
| Another user's lesson (web) | 404, the same answer as a missing lesson. |
| Desktop or web read fails | No rings; the popup says "Step strength could not load." |
| Phone cannot reach the computer | The last known rings with "Last updated …" (with the date when it is not today) and the connection error. |
| Phone gets a body that is not valid | "The computer sent step data that the phone cannot read. Update OrbiTutor on the computer." |
| Lessons that run on the phone | No ring and no read (solo mode is out of scope). |

### L2. Step card and practice from a step

1. The step card in the plan view (desktop, web) and as a sheet (phone): title, summary, ring, due text, session count, **Practice this step**.
2. **Practice whole topic** on the plan view (at most 5 steps, most due first).
3. `practiceSource` on `ChatRecord`, the step span and the step-to-proposition link in `packages/core`, and the optional `step` field on the `problem` tool.
4. A concluded problem writes a `review` event (lowest grade for each step in the session).

Done when: a practice from a step asks about that step, and its result changes the ring and the due date in all three apps.

State: PR #44 into `feat/learning` (2026-12-22). The tester, the validator (desktop and phone), the reviewer and the security-auditor are done, and their findings are fixed.

Error states (PLAN.md section 6). Each has a test.

| State | Behaviour and message |
| --- | --- |
| No model access when the learner starts a practice | Desktop and web: the setup dialog opens, and no session is made. The server refuses too: `503` with the `models_not_configured` envelope, and it makes no session. The phone shows its message for that envelope, with "and then try again" at the end: the learner sent no message. |
| The practice start fails on the server | `500 "The practice could not start. Try again."` The server deletes the session that it made, so no empty practice stays in the list. |
| The lesson does not exist | `404 "The lesson does not exist."` No session. |
| A step is no longer in the plan | `409 "A step is no longer in the lesson plan. Open the plan again."` No session. |
| The practice body is not valid (no step, more than 5 steps, a bad id) | `400 "The practice steps are not valid."` No session. |
| The phone cannot reach the computer | The step card shows the last known ring and "Practice needs your computer. Connect to it, and then try again." The practice buttons are off. |
| The model poses a problem with a `step` that is not in the session | The tool refuses the call with the list of the session's steps. The model poses again. |
| A problem has no `step` in a session with more than one step | The tool refuses the call with the list of the session's steps, so that no result is lost. One step: the problem counts for that step. |
| The step strengths did not load | The card shows the read error, not "not complete". While they load, it shows "Loading…" (desktop and web). |
| The learner closes the plan during a slow start | The practice does not open. Desktop and web: the app deletes it. Phone: it stays in the session list (the gateway has no delete). |
| The browser cannot keep the first message | "The practice could not start. Try again." The app deletes the session. |
| The learner taps or clicks again after the practice is made, while its screen still comes | Nothing: one start makes one practice. This holds for each start (step card, whole topic, **Warm me up**, due list). Desktop and web: the start stays locked until the navigation ends. Phone: it stays locked until the learner comes back to the screen. |
| The practice screen does not open after the start | The start works again. Desktop and web: when the navigation ends. Phone: after 2 seconds, if the screen still has the focus. |
| The ledger cannot be written at the end of a practice turn | Logged. The turn is saved. The next turn writes the missing reviews (idempotent). |
| A problem is dismissed | No review (PLAN.md 4.4). |

### L3. Due list

1. Route `GET /api/practice/due` (gateway allow list, `security-auditor`).
2. Desktop and web: a "Due practice" section on the home screen (web: on `/chat/new`, because the web app has no home screen) and a count in the sidebar. Phone: a "Due" section at the top of the Practice tab.
3. A click opens the practice for that step (made when opened, no model call before).

Done when: a step that is due today shows in all three apps, and it leaves the list after the practice.

Rules of this slice:

- "Due" is a local calendar day, the same as the ring text "Due today". The server does not know that day. It sends the steps that are due in the next two days too, and each client keeps the steps of its own day (`dueToday` in `packages/core/src/practice-due.ts`).
- One request reads the ledger one time, and then only the title and the plan of the lessons that have a step in that window (`ChatStore.getLesson`, ADR 0003).
- Events that come in 250 ms make one read. The phone also reads the list when the app comes back to the foreground.
- The list moves to the new day at midnight (desktop, web) or at the next read (phone).
- When the learner leaves the home screen or the Practice tab during a slow start, the practice does not open (the same rule as the step card of L2). The desktop and the web app delete it. The phone keeps it in the session list, because the gateway has no delete.
- The web app (fact `newSessionIsHome`): the section is above the message box of `/chat/new`, in the teaching draft and in the practice draft. The sidebar row opens that page. When the learner is there already, the row unfolds the section and keeps the draft. On phone widths it also closes the sidebar.
- With no due steps, the home section, the sidebar count and the phone section do not show.
- The phone keeps the last known list in memory, for one pairing (the same rule as the rings of L1).

Error states (each has a test):

| State | Behaviour |
| --- | --- |
| Lesson deleted | Its steps leave the list. The ledger keeps the lines. |
| Step not in the plan | The step does not show. |
| Lesson file not valid | Its steps do not show. The server logs it one time for each version of the file. |
| Broken ledger line | Skipped and logged; the good lines give their steps. |
| Ledger cannot be read | `500 "The practice data could not be read."` Desktop and web: "The due practice could not be read." with "Try again", and the last list stays. |
| Phone cannot reach the computer | The last known list with "Last updated …" and "Practice needs your computer."; the rows are off. A read that fails on the network has the same effect, before the connection check knows it. |
| Older computer (403 or 404) | The phone says "Update OrbiTutor on your computer to see your due practice." |
| Body not valid | The phone asks for an update of the computer; the desktop and the web app show the read error. |
| No model access when opened | The setup dialog (desktop, web) or the setup message (phone); no session is made. |

State (2026-12-22): built on `feat/l3-due-list`, on top of L2. Tester, security audit (no findings at `265b6408`, and none for the later changes up to `10788195`) and review done; the review findings are fixed. L4, L5 and PR #48 are merged into this branch. The real desktop server (Chrome) is checked. The check found that the sidebar count stopped after the learner left the home screen: fixed, with a test and a second check. The iPhone 17 Simulator is checked: the list and its order, a practice from a row, the step that leaves the list, the practice of 5 steps, the warm-up, the return from the background, the state with no connection, and a phone that forgot its computer. Not checked: the Electron window.

Web app (2026-12-22, branch `feat/web-due-and-streak`): the final check found that no page of the web app showed the list, because the web app has no home screen. The list is now on `/chat/new`. Checked in the real web app (production build, Postgres, two users): two quick clicks on a row, the sidebar row from a lesson, from `/settings` and from `/chat/new`, the sidebar of phone widths, user B sees nothing of user A, no model access, the database stopped, and the first message. In a low window the empty state gives way first, then the list, so that the message box stays on the screen.
- **Fixed (2026-12-27, branch `fix/keyboard-and-chat-messages`):** the Tab key did not reach the rows of the list or the study days. The app stops the browser's own Tab walk, because Tab goes to the message box and Shift+Tab changes the thinking level. The Tab chain of the desktop's home screen and of the web app's `/chat/new` now has the message box, the due list, the study days, and then the message box again. Enter starts the practice of a row. Each control shows a focus ring, and a row keeps the focus when its practice does not start. While the panel of the study days is open, Tab stays on its button; Escape or Enter closes the panel. Checked in Chromium on the desktop server with sandbox data. The layout of `/chat/new` was checked there too, with the web app's fact on. Not checked: the real web app.

Mutation run (`practice-due.ts`, and the parser lines 57 to 92 of `practice-steps.ts`): 174 of 179 mutants killed (97.21 %). After the run, a new test kills one more (`lessonOf` without the kind). The last 4 cannot change a result:

- `lesson.tree?.nodes ?? ["…"]`: a text has no `id`, so no step matches it.
- `typeof value === "object"` as `true`: a value that is not an object has no valid `stepId`, so the parser still gives null.
- `typeof level !== "string"` as `false`: `LEVELS.includes` refuses each value that is not a level.
- `typeof sessions !== "number"` as `false`: `Number.isSafeInteger` refuses each value that is not a number.

### L4. Show in chat

**Show in chat** on the step card closes the plan view and scrolls the lesson to the first message of the step span (desktop, web and phone, with the phone's existing message param).

State: built, tested, reviewed and checked in the real apps. PR #45 goes against `feat/learning`. Mutation run of `step-chat-target.ts`: 65 of 71 mutants killed. Five survivors empty a text of the card, and the tests compare with the shared constant. The sixth showed a condition that was not necessary, and it is removed.

Check in the real apps (2026-12-22, a seeded lesson of 63 messages, a fake provider): the desktop server in Chrome and the iPhone 17 Simulator, in light and dark. The message stays in place after the jump, also when earlier messages load above it on the phone. The jump also works while the strengths load, after their read failed, during a streamed answer (desktop) and after a zoom and a pan of the plan (phone). The check found four small problems, which are fixed. The notice covered the message (desktop and phone), the highlight of a card was too strong (desktop), and a deleted lesson gave two messages in the card. Not checked: the Electron window and the web app.

How it works:

- `packages/core/src/step-chat-target.ts` finds the message. It uses `stepSpan` of slice L2. A message starts at its first text, or at its first answered question when it has no text. When the first message of the span is not in the chat history, a message of the span wins over a closer message of another step.
- Desktop and web: the plan view closes, the transcript scrolls to the message and highlights it for 2 seconds. The URL does not change, so a second click on the same step works.
- Phone: the plan sheet closes, and the open session draws the page that starts at the message. The issue asked for the message param of the route. The code does not use it, because the param works only when the session opens. A new open of the session loses the text in the composer.
- The knowledge graph links now also open at a question with no text.

Error states (each has a message and a test):

| Error state | What the learner sees | Tests |
| --- | --- | --- |
| The step has no teach call, or no message shows | The card says "The chat history has no message about this step yet." No button. | `step-chat-target`, `show-in-chat` (ui), `app-show-in-chat` |
| The first message of the step is not in the chat history (for example an open question, which shows in the dock) | The nearest message, and "The first message of this step is not in the chat history. This is the nearest message." | `step-chat-target`, `show-in-chat` (ui), `app-show-in-chat` |
| Phone: the message is in the record but not drawn | The phone draws its page. No message is necessary. | `app-show-in-chat`, `transcript-window` |
| The transcript cannot find the message | "The chat could not go to this step. Try again." | `show-in-chat` (ui and phone) |
| The lesson was deleted before the plan view opened | The card says "This lesson was deleted. Its chat cannot open." No button, and no second error in the card. | `show-in-chat` (ui), `app-show-in-chat`, `practice-steps` |
| Phone: no connection | The jump works, because the phone has the whole record. | `app-show-in-chat` |
| The strengths load, or their read failed | The button works. | `show-in-chat` (ui) |

Limit: the card knows about a deleted lesson from the read of the step strengths. A lesson that is deleted while the plan view is open still jumps in the chat that is on the screen.

Follow-up (older than L4): while the phone's plan sheet closes, it shows "The teacher has not made a plan yet." for a moment. The session screen drops the step list when the sheet starts to close. Fixed in `7a10ecf6`: the sheet keeps its last step list until it is closed (test: `plan-sheet-closing`).

### L5. Welcome back card

The card at the top of a lesson after a gap of 2 or more days, with the last step, the next step, links and **Warm me up** (at most 3 problems on the last 1 to 3 steps). No model call for the card.

State: PR #46 against `feat/learning` (2026-12-22). Built, tested, reviewed, and checked in the real desktop server (Chrome) and on the iPhone 17 Simulator. Not checked: the Electron window and the web app. It uses the practice start and the step span of L2, and the chat targets and jumps of L4. The rules are in `packages/core/src/welcome-back.ts`.

Rules that the code uses:

- The gap is 2 local calendar days, not 48 hours. "2 days ago" then means the same as for the learner, and a change to or from summer time does not move the limit.
- The last message is the last learner or tutor message in the order of the lesson. The largest time does not count, so one message from a wrong clock does not hide the card for good.
- The card sits over the transcript, not in it: a lesson opens at its end, so a card in the transcript would be out of view. On the phone it goes away while the keyboard shows.
- A return to a window or an app that stayed open counts as an open of the lesson.
- A close stores the time of the last message, on this device only (browser storage, or the Keychain on the phone). The card shows again only after a newer message and a new gap.
- The warm-up takes the last 1 to 3 different steps that the lesson reached, with the current step. The current step can get a review before it is complete.
- "Next" is a step that the lesson did not reach and whose prerequisites it did reach. A step after the current one goes first, then the plan order.
- The limit of 3 problems is `maxProblems` on `practiceSource`. The server keeps it: the `problem` tool refuses a problem over the limit. A dismissed problem and a retest count. After the last problem, the apps do not offer **Next problem** (`nextProblemReady` in core). The composer stays, so the learner can still ask questions.
- The card takes space from the transcript. When the reader is at the end, the transcript goes to its end again. When the reader scrolled up or used a link, it does not move.
- After the card closes at the end of the lesson, the transcript follows the next reply. On the desktop and the web app, the transcript itself does this for each size change, not the card (`useFollowEnd` in `packages/ui/src/components/ai-elements/use-follow-end.ts`).
- In a window of at most 700 px high, the card hides the summary and cuts each step title to one row. The smallest desktop window is 600 px high, and an open question needs the room. The full title is in the tooltip.
- The card stays after a warm-up, because its links are still useful. A practice does not change the last message of the lesson. The card goes when the learner sends a message in the lesson or closes it.
- **Fixed (2026-12-27, `fix/phone-large-text`):** with a large text size on the phone, the card and the composer filled the screen, and the title of the lesson ran into the status bar. From a text scale of 1.6, the card now takes at most 30% of the screen height. Its title and the close button stay, the rest scrolls, and the actions come first. The lesson title, the phase and the Plan chip have a text size limit. Checked on the iPhone 17 Simulator at the normal and the largest accessibility size: lesson text shows, the card scrolls, and typing works. The limit of the card title came after that check, so only a test covers it. Not checked: the iPhone SE.
- **Open (2026-12-27):** a change of the text size while the app is open does not always show at once. On the Teach tab, the text kept its old size until the next update of the screen. The open lesson changed at once, but its usage line was partly off the screen until the lesson opened again. React Native 0.88.1 has its setting for this on (`enableFontScaleChangesUpdatingLayout`). The cause is not proved.
- **Fixed (2026-12-24), older than L5:** the chat on the desktop and the web app showed raw error text when the server or the database was down: "Something went wrong: Failed to fetch" and `Something went wrong: {"error":"Service unavailable."}`. The banner now has clear words for these two cases, and for a provider that refuses the key, the usage limit or the model, or that is down (`packages/ui/src/lib/chat-error-text.ts` and `packages/core/src/provider-error-text.ts`, the words of the phone). For any other error of the app's own server, it shows the readable message after "Something went wrong:". The phone now uses the same rules (2026-12-27, `providerStreamError`): a 403 names the key only when the provider's words do. Any other 403 has its own fixed text. **Fixed (2026-12-27, branch `fix/keyboard-and-chat-messages`):** a signed-out learner sees "You are signed out. Sign in, and then try again. Your text stays on this page.", and in the web app a link that opens the sign-in page in a new tab. A busy server gives "OrbiTutor is busy. Wait a moment, and then try again.", because the chat does not send the message again. The Tab key reaches the actions of the banner from the message box and from an open built-in question. **Open:** while a question of a plugin is open, its own Tab walk does not reach them (`plugin-question-dock.tsx`).
- **Fixed (2026-12-27), security, older than L5:** the lesson record kept the raw text of the provider, also when that text had a part of the learner's key. The desktop app and the web app now save and show only fixed texts for a provider error (threat model, rule 2; branch `fix/provider-error-storage`). The rule covers lessons, side chats, jobs, plugin agents, plugin tasks, the account export, web search and dictation. The live events of a reply have the fixed text too (`packages/server/src/agent/saved-provider-errors.ts`), and the log has only the exit code of the Claude command line tool, the size of its error output and a known cause. An older record gets the fixed text when the app reads it (`packages/core/src/saved-errors.ts`). **Open:**
  - An older record keeps its raw text on the disk or in the database until the app writes it again. A one-time rewrite needs a backup on the desktop first.
  - An older text can pass with a key in an unknown format, if it has no status at the start and no word such as "key" or "token" directly before the key. A key with fewer than 8 characters, a key with the form of a UUID, or a long key after a slash, also passes in such a text, and in a new error that a plugin makes itself: the app's own errors have the same forms.
  - An error of the app that has a possible key shows "The app does not show this error, because it can have a part of a key." Examples of both sides are in `packages/server/tests/provider-error-table.test.ts`.
- **Follow-up issue (phone, no code yet): use the shared rule for provider errors.** PR #57 is merged. Start after PR #59 merges.
  - The engine (`apps/mobile/src/solo/engine/entry.ts`) must use `savedProviderError` from `packages/core`. This includes a reply with `stopReason: "aborted"` (`savedAbortText`) and the field `diagnostics`. The comment of `providerStreamError` there must name `packages/core/src/provider-error-text.ts`, because the file moved from `packages/ui`.
  - `describeError` (`apps/mobile/src/lib/user-error.ts`) must know the new texts. It must not log a raw message.
  - The phone must clean the older records that it copied (`apps/mobile/src/store/mirror.ts`), for example with `cleanStoredErrors`.
- Each closed lesson leaves one small entry (the lesson id and a time) on the device, also after the lesson is deleted. No code removes it: the cost is a few bytes.

Error states. Each has a test.

| State | Behaviour and message |
| --- | --- |
| A lesson with no plan | The card shows the days and **Last message**. No steps and no **Warm me up**: a practice needs a step. The link is still useful, so the card shows. |
| A plan with no step started | The card shows the first step as "Next" and **Last message**. No **Warm me up**. |
| The plan changed and dropped a step | The card ignores the step. If the plan changes after the card shows, the start gives "A step is no longer in the lesson plan. Open the plan again." |
| No model access when **Warm me up** starts | Desktop and web: the setup dialog opens. Phone: its message for that refusal. No session is made. |
| The learner closes the card during a slow start | The practice does not open. Desktop and web: the app deletes it. Phone: it stays in the session list (the gateway has no delete). |
| The phone keyboard hides the card during a slow start | The start goes on and the practice opens. An error shows when the card comes back. |
| The phone cannot reach the computer | The card shows the shared connection message. The card and its links still work, because the phone has the lesson. |
| The lesson runs on the phone (solo mode) | The card shows with no **Warm me up**. |
| The last message has a time after now (a wrong clock), or messages have no time | A future time: no card. A message with no time, or with a time that no date can hold, is skipped. |
| The time zone name is not known | The days use UTC. |
| The chat cannot scroll to a message | Desktop and web: "The chat could not go to this message. Try again." Phone: the notice of L4. |
| The browser storage or the Keychain fails | The close holds until the lesson opens again. |
| The model poses a fourth problem | The tool refuses it and tells the model to end the session. |
| `maxProblems` is not a whole number from 1 to 10 | `400 "The practice steps are not valid."` No session. |

Mutation run (2026-12-22, `welcome-back.ts` and `practice-source.ts`): 402 of 417 mutants are killed (96.4%). The first run killed 395. Seven of its survivors were test gaps, and a second run on those lines killed them. The 15 that stay:

- `welcome-back.ts` (5): the text `MESSAGE_SCROLL_FAILED`, which the UI test checks and this run did not include. The null check of `closedAt`: a null is never larger than a real time. Three on the 24-hour check, which only saves work.
- `practice-source.ts`, slice L5 (2): the check for no limit (a number is never `>= undefined`), and the `toolCall` check, which `practiceProblemForCall` does again.
- `practice-source.ts`, slice L2 (8): type checks that a later check repeats, a proposition that is set two times with the same data, an equal grade, and the order of steps with the same due time (the sort keeps it).

### L6. Streak and study calendar

1. `packages/core`: study days in a time zone, the run with 2 rest days each week, the month calendar and the counts. Mutation tested.
2. Route `GET /api/study/summary?tz=` (gateway allow list, `security-auditor`).
3. Desktop: on the home screen. Web: in the header of `/chat/new` (the web app has no home screen). Phone: at the top of the Practice tab.
4. No notifications and no loss text.

State: done. PR #37 is merged into `feat/learning`. "Steps complete" reads the review ledger of slice L1 through its store and the core replay (`replayLedger`). It counts the first completion of each step of the lessons that still exist. A completion is no study day. The summary runs the L1 one-time backfill first, so old lessons count. Solo mode on the phone has no ledger, so it shows no "Steps complete" row. The web app has no home screen, so it showed no study days until 2026-12-22 (branch `feat/web-due-and-streak`). They are now in the header of `/chat/new`, and checked in the real web app.

Cost: the server keeps the activities of each chat in a per-user cache (`registryState`) with the chat's `updatedAt` and message count. It reads a full chat again only when the chat changed. One summary does one Intl call for each 15-minute block (`localDayMemo`), not for each activity. Measured CPU time for 200 chats with 40,000 messages: about 670 ms before, about 110 to 165 ms after (`listChats` alone: 65 to 90 ms). The desktop and the web app read again on focus at most once a minute while the panel is closed. The phone reads again on pull to refresh. "Steps complete" adds the cost of the L1 steps route to each summary: two full ledger reads (the backfill check and the replay), one parse, one sort and one FSRS replay. This is some milliseconds for a few thousand ledger lines.

Rules that the code uses. The owner accepted them and the text "No rest days left this week" (2026-12-22); they are now in PLAN.md 4.9:

- A dismissed practice problem is no study (it gives no review either, PLAN.md 4.4).
- A practice session counts in "Practice sessions" when it has at least one concluded problem. A lesson counts in "Lessons started" when it has at least one learner message. Each one counts in the week of its first activity.
- "Problems solved" counts the outcomes `solved` and `solvedWithHints`.
- Only the missed days inside the run use rest days. A new run always starts with the full rest days of its week.
- "Steps complete" counts each step that the learner ever completed in a lesson that still exists, also when a later plan change removed the step. A step counts in the week of its first completion.
- The L1 backfill dates a completion with no message time at the time of the backfill, so such a step can count in the week of the first summary read.
- Calendar shades: 0 (no study), 1 (1 to 4 activities), 2 (5 to 14), 3 (15 or more). An activity is one learner message or one concluded problem.

Error states (each has a message and a test):

| Error state                                                                  | What the learner sees                                                                             | Tests                                                                             |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| The time zone name is missing, empty, longer than 64 characters or not valid | The days use UTC. The line "The days use UTC, because the time zone of this device is not known." | `study-summary-core`, `study-summary-route`, `study-summary-ui`, `app-study-card` |
| No study yet                                                                 | "0 study days" and "A lesson message or a practice problem makes a study day." No loss text.      | `study-summary-core`, `study-labels-core`, `study-summary-ui`, `app-study-card`   |
| A chat file that is not valid JSON                                           | The store skips it. The other chats count.                                                        | `study-summary-route`                                                             |
| A chat whose messages cannot be read                                         | The server skips it and logs it. The other chats count.                                           | `study-summary-core`, `study-summary-route`                                       |
| A message with a missing or broken time, or a time after today               | The message does not count.                                                                       | `study-summary-core`                                                              |
| Desktop and web: the route fails or sends a bad body                         | "The study days could not be read." and Try again.                                                | `study-summary-ui`, `study-summary-control`                                       |
| A calendar day in the body that is not valid                                 | The day does not show. The other days show (one check in core: `study-parse.ts`).                 | `study-parse-core`, `study-summary-control`, `study-api`                          |
| Phone: an older computer (403 or 404)                                        | "Update OrbiTutor on your computer to see your study days."                                       | `study-api`, `app-study-card`                                                     |
| Phone: a body that is not valid                                              | "The computer sent study days that are not valid."                                                | `study-api`, `app-study-card`                                                     |
| Phone: a server error (5xx except 502)                                       | "The computer could not read your study days. Try again." and Try again. The card keeps its data. | `study-api`, `app-study-card`                                                     |
| Phone: the request fails on the network                                      | The shared text "The phone lost the connection to the computer. …" and Try again.                 | `app-study-card`                                                                  |
| The review ledger cannot be read                                             | No "Steps complete" row. The other counts show. The server logs it.                               | `study-summary-route`, `study-steps-core`, `study-summary-ui`                     |
| The L1 backfill cannot be written                                            | The server logs it. The count uses the ledger as it is.                                           | `study-summary-route` (backfill written)                                          |
| A body with no steps count, or a bad one (an older server, phone solo mode)  | No "Steps complete" row. The rest of the summary shows.                                           | `study-steps-core`, `study-summary-ui`, `app-study-card`                          |
| Phone: no connection                                                         | The card does not show. The tab says to connect (as before).                                      | existing Practice tab tests                                                       |

### L7. Onboarding wizard, desktop and web

The full-screen wizard (PLAN.md 4.10) at the first start, with Skip and Back on each page, and "Run setup again" in Settings. It uses the existing settings components.

State (2026-12-22): built on branch `feat/l7-onboarding`, PR #38 ready for the merge. The validator passed 7 of 7 criteria on desktop and web. The reviewer and security-auditor findings are fixed (masked key inputs, own section names in the settings route, the lesson page warnings, a fixed model save message). Decision: ADR 0004 (one wizard replaces the web app's old first-run screen).

- Code: `packages/core/src/onboarding.ts` (pages, "done" or "skipped" for each page, when it shows), `packages/server/src/server/onboarding-body.ts` (`PUT /api/settings/onboarding`), `packages/ui/src/components/onboarding/` (wizard, pages, "Run setup again"). The desktop fills the new `PhonePairing` slot.
- Error states, each with a test: a key that fails its check (the Providers section's inline message, Next stays off), no model access (Next off with a hint), a failed status write (alert, the page stays), a settings record that cannot load (no wizard), a model catalog that cannot load and a failed model save (the setup flow's messages), and the lesson page after skipped model access or skipped model slots (a warning for each, Finish opens no lesson). A cancelled ChatGPT sign-in keeps the desktop row's own message.

### L8. Onboarding wizard, phone

The phone wizard: welcome, pairing (the existing screen), dictation, first lesson. Check on the Simulator (SE and Pro Max).

State: PR #39 (`feat/l8-phone-onboarding`), ready for the merge. Tester, reviewer and security-auditor ran; the review findings are fixed. Simulator: checked on an iPhone 17 (the welcome page also on an iPhone SE). The check found that the pairing message was under the footer; the wizard now shows it in the footer. Not checked yet: the iPhone SE and Pro Max sizes for pages 2 to 4 (the Simulator panel needs the owner's approval for each new device), and a real pairing with a test computer in the wizard (the Jest tests cover it).

Design: the wizard is the route `/onboarding` of the phone (`apps/mobile/src/app/onboarding.tsx`). Its pages are welcome, pair with a computer (`phone`), dictation and lesson. The phone keeps the page statuses in its own Keychain record (D-029 in `apps/mobile/docs/DECISIONS.md`) and uses the `@orbitutor/core/onboarding` rules. "Run setup again" is in the header of Settings, as on the desktop.

Error states (each has a message and a test):

1. The pairing fails or the code expired: the pairing panel shows the existing refusal text, for example "The pairing code is not valid or has expired. Show a new QR code on the computer." The page stays, and Skip stays on.
2. No network while the phone pairs: "The phone cannot reach <computer>. Check that the phone and the computer are on the same Wi-Fi or both on Tailscale." The page stays.
3. The learner cancels the "Allow this phone?" wait: no message; the page is ready for a new code.
4. The Deepgram key fails its check (lessons on this phone): the key row's text "This is not a complete key. Copy the full key, and then paste it again." Nothing is saved.
5. The learner denies microphone access: "Microphone access is off for OrbiTutor." with an Open Settings button. The page stays usable, and Next stays on.
6. The phone cannot save a page status (Keychain error): "The phone could not save this step. Try again." The page stays.
7. The phone cannot read the saved statuses at start: the wizard does not show by itself, and the app starts as before. "Run setup again" still opens it.
8. The lesson page with no computer and no lessons on this phone: "Pair with a computer before your first lesson. The next screen shows how." The button is "Finish setup".

## S. Phone sync (ADR 0005)

The slices S1 to S9 are in ADR 0005, "Slices". No slice shows sync to a learner before S7. Never release the solo version of the phone without two-way sync.

- **S1, merge rules and parser: done** (PR #63, with its audits and reviews). For S2, S3, S4 and S6, use only `@orbitutor/core/sync/index`, and read the slice rules in ADR 0005. The main rules:
  - Save the mark (`carrier`, `relayed`) with each item, also with each side chat message and picture.
  - Save `hash` with each graph line, and `heldIds`, `applied` and `keepsRest` with each delete record.
  - Send a family only through `versionsToSend`, `wireVersion` and `wireDeletes`.
  - Give the saved mark to `versionOfRecord`, and use `continueVersion` for a new message.
  - Use `mustSync` with the saved `settledHashes({ sent, received, early, now })`.
  - Show a notice for each version in `movedToTrash`. Show `full`, `leftOut`, `placesLeftOut` and `cut` to the learner.
  - The long random run is `npm run test:sync -w @orbitutor/server`.
- **S2, desktop stores: done** (PR #68, with its audits and reviews). The rules for S4 are in ADR 0005.
- **S3, phone stores: built** (PR #67). Open: check these on a real iPhone, with a Release build and a copy of a real store: the change to schema version 2, its copy, `VACUUM` and the time of the hashes.
- **S4, desktop sync service:** part 1 (lessons, pictures, manifest) is done (PR #71). Part 2 (graph, folders, practice, delete request with the version, "Remove device") is in progress on `feat/sync-s4-part2`.
- **S5:** not started. The rules are in ADR 0005, S5. Open question: does a plugin get `waitsForLearner`?
- **S6:** not started. The rules S6-1 to S6-6 and the other rules are in ADR 0005, S6.
  - **Added by S3:** the limits for families and bytes from one computer, the checks of a picture before the download, the cleanup of unused picture files, no merge of a busy lesson, a measurement of `strangeFamilies`, the error states of the stores, and the earliest refused time in place of the 5 days.
  - **Needs the owner's approval:** the text "This lesson has changes from another device. Send a message to continue it."
- **S7:** not started.
  - **Added by S3:** show the lessons that "Restore all", "OK" and "Empty the Trash" skipped. Say that the lessons and ideas of a removed computer stay.
  - **Added by the owner (2026-12-28):** a row menu for practice sessions on the phone.
- **S8, practice, folders and delete on the phone alone: done** (PR #69). Open: a practice session has no menu on the phone, and the Trash has no screen before S7. A check on a real iPhone is open.
- **S9:** not started.
- Open on a real iPhone: the checks of S3 and S8.
- Not proven in S1: no real provider answer, and no time measurement on an iPhone. The mutation check did not run, because the change is over 300 lines.

## F. Assistants on the phone

The details are in `apps/mobile/docs/ISSUES.md`, issue 12.

- **F1, research, demos and figures: merged into `feat/learning`** (PR #60). It waits for a check on a real iPhone with a new native build. The mutation check did not run.
- **F2, pictures and PDFs: not started.** It needs new native packages, and thus one more native build.

## R1. Move the releases to the monorepo

The owner decided on 2026-12-28: no new desktop or phone release until the whole release process is in this monorepo.

Facts (checked 2026-12-28):

- The installed desktop 0.9.0 reads its updates only from `cnovelles/orbitutor` (`electron-builder.yml` at tag `v0.9.0`). Thus it needs one last release there whose update feed points to the monorepo, or an install by hand.
- `cnovelles/orbitutor` must stay public until then.
- The monorepo has the feed configuration (`apps/desktop/electron-builder.yml`), but it has no release.
- `release-please.yml` fails on `main` with "GitHub Actions is not permitted to create or approve pull requests" (run 51053401734). An admin of the repo (Jsn667) must turn on this setting.
- `release-desktop.yml` starts on each pushed `v*` tag. **Warning: never push a `v*` tag by hand.**
- `.release-please-manifest.json` has 0.9.0 for both apps. `release-please-config.json` starts the changelog at `bootstrap-sha` 1ca50003.
- The release notes link of the phone (`apps/mobile/src/app/general.tsx`) points to `cnovelles/orbitutor-mobile`.

Acceptance criteria:

1. A repo admin turns on the setting, and `release-please.yml` passes on `main`.
2. The next version numbers and the changelog base of both apps are checked before the first release PR merges.
3. The tag that the release flow makes starts `release-desktop.yml` as planned, or the documents say how to start it. No person pushes a tag by hand.
4. The desktop release has all its files, and the secrets that it needs are in the monorepo.
5. An installed 0.9.0 gets the new version: through one last release in `cnovelles/orbitutor`, or through a documented install by hand. The owner chooses.
6. After that install, the app finds its next update in the monorepo.
7. The learner's courses and settings stay after the update. Make a dated backup first.
8. A phone release builds from the monorepo (`apps/mobile/docs/RELEASES.md`), and the release notes link points to the monorepo.
9. No release has lessons on the phone without a computer before two-way sync works.
10. Only after all of the above: archive the two old repos (owner's yes first).

## W1. Serve the demo page from a route in the web app

Necessary before the web app has real users. Not for Electron 44, where the header made a page with WebRTC hang. Source: ADR 0006 and PR #62.

A static route gives the outer demo page with the response header `Connection-Allowlist` (the value is in ADR 0006). It closes gaps of the demo block in Chrome that a `srcdoc` page cannot close.

Acceptance criteria:

1. The web app shows each demo through the route. The demo HTML gets to the page in a way that is measured.
2. The route is left out of the header in the Next config that applies to all pages (`packages/server/next-config.ts`). That header replaces a `Content-Security-Policy` that a route sets itself.
3. A test checks both headers of the route as they arrive at the client.
4. A browser test in Chrome counts no request for prerender, WebRTC and preconnect.
5. The desktop app does not send the header, and its demos still work.

## M. Small issues

- **M1. Flaky test.** `packages/server/tests/atomic-write.test.ts`, "folders in the way fail at once" (from line 167), fails when the write takes 50 ms or more. Make the test independent of the machine speed.
- **M2. Web client budget: done** (PR #68). The client JavaScript is 3796.9 KB (gzip) of 3921.0 KB.
- **M3. Security guidance size.** `.claude/claude-security-guidance.md` has 8165 of 8192 bytes. Shorten it without the loss of a rule (ADR 0005, "Threat model", has a proposal).
- **M4. Phone, setup text.** "Set up your models" at the largest text size: the words break in a narrow column, and the model name is cut. Put the value under the label at accessibility sizes.
- **M5. Phone, pairing.** The keyboard covers the "Pair" button on "Pair with your computer" until the learner scrolls. Use the layout of the key screen.
- **M6. Phone, running card.** One report: a new running card can be hidden below the composer with the keyboard open. It did not repeat. The scroll code is older than PR #60.
- **M7. Desktop, ended assistant.** The desktop shows two rows when the learner ends an assistant. The phone shows one.
- **M8. Research pages.** A page can make research open another public HTTPS address with words of the research question in it. The phone limits the path and the query to 500 characters. The desktop has no limit (PR #60).
- **M9. Checks not done for the network blocks** (PRs #62 and #64): Firefox and Safari, the packaged desktop app in its window (with `smoke-demo-runtime.mjs --browser`), the context menu and a drag of a link, the demo block on a real phone, and a real Google profile picture.
- **M10. The delete of many lessons blocks the server.** A delete of 100 lessons with 400 jobs needs about 17 s, and the server answers no other request in this time. A running reply in another lesson stops too. Do these steps in this sequence:
  1. Do not move the job files when the lesson has no other version. This removes about half of the time. The erase must then not delete the jobs of a lesson that came back with the same id.
  2. Write the families in two phases: all family files with `pending`, one sync of `sync/families`, all removals, one sync of `chats`, and then the last family files. Test a stop between the phases.
  3. Show "Deleting…" with the count. Consider parts with a pause between them. Each part must check again for running work.
- **M11. Four weak points from the check of the real desktop app** (PR #68):
  1. A lesson file that is damaged or from a newer app shows only "No such session". Say what is wrong with the file.
  2. A damaged folder file empties the graph with no message. Show an error.
  3. Ideas of a deleted lesson show as "unlabeled". Give them a clear name.
  4. The label of the study days is old after a delete. Read it again after each delete.
