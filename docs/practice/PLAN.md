# Learning features plan: spaced practice, streaks, step card, onboarding

- Status: agreed with the owner in chat on 2026-12-21. No code yet.
- Issues: `docs/ISSUES.md`, L1 to L8.
- Decision record for the data model: `docs/adr/0003-practice-review-ledger.md`.

## 1. Problem

A learner finishes a lesson, or leaves one half done for some days, and forgets the content. Practice mode exists, but it is separate from teaching. The learner must start a practice session and remember what to ask. Nothing tells the learner when to practice again, and nothing shows how well a step is known.

## 2. Priorities (owner)

1. Spaced practice from lessons (main priority).
2. Streaks.
3. A step click that shows the step in the chat.
4. Onboarding (lowest).

All three apps (desktop, web app, iPhone) get each feature in the same slice (owner decision).

## 3. What exists today (2026-12-21)

- A lesson is a `teach` chat (`ChatRecord`, `packages/core/src/contracts/chat.ts`). The desktop stores each chat in `<dataDir>/chats/<id>.json`. The web app stores chats in Postgres (`apps/web/server/pg/chats.ts`).
- A lesson plan is a `PlanTree`: a flat graph of steps (`PlanNode`, id = agent slug) with edges (`packages/core/src/contracts/plan.ts`). It has no chapters. OrbiTutor does not store step completion. `derivePlanStatuses` calculates "current", "visited" and "upcoming" from the teach calls tagged with a `nodeId`.
- A practice chat has `kind: "practice"`. Each problem ends with a `conclude` tool call (`packages/server/src/agent/tools/practice.ts`): `outcome` is `solved`, `solvedWithHints`, `movedOn`, `surrendered` or `dismissed`. The result stays only in the transcript. No store collects results.
- Knowledge graph nodes are propositions (`GraphNode`, id `n_…`). Each has `provenance` points `{chatId, messageId}`. Plan steps have no link to propositions.
- The plan view (`PlanPopup` in `packages/ui/src/components/plan-block.tsx`; phone `plan-sheet.tsx` and `plan-graph.tsx`) has no click action on a step.
- The knowledge graph card already links each session at the node's message (desktop, web and phone).
- Each message has a `timestamp` in milliseconds. Nothing counts study days.
- First run: desktop and web have a key setup dialog (`setup-dialog.tsx`). The phone has only the pairing screen (`pair.tsx`).

## 4. Agreed design

### 4.1 Unit: the plan step

Spaced practice tracks each **plan step** of each lesson. The key is `(lessonChatId, stepId)`. A practice session asks about the step's content. The propositions that the step taught are hidden targets for the problems.

The link from a step to its propositions: the **step span** is the part of the lesson transcript from the first teach call tagged with the step's `nodeId` to the first teach call of a different step. A proposition belongs to the step when one of its provenance points is a message in the step span. A step with no propositions still gets practice: the model uses the step span text.

Scopes:

- **One step.**
- **Whole topic**: all complete steps of one lesson. The session picks the steps that are most due first (lowest recall chance), at most 5 steps in one session.
- No chapters (owner decision). The plan format does not change.

### 4.2 When a step is complete

A step is complete when the lesson moves past it: the step becomes "visited" in `derivePlanStatuses`. A lesson that is half done still gets practice for the steps that it covered.

The server writes a `completed` event to the review ledger (4.4) at the end of the turn that moves past the step. A one-time backfill writes the events for the existing lessons, with the time of the first teach call on the later step.

### 4.3 Schedule: FSRS

- Algorithm: FSRS (the current Anki algorithm), default parameters, desired retention 0.9, no short-term learning steps (all intervals in whole days).
- The first practice is due **1 day** after the step is complete (the owner asked for about 1 day). After that, FSRS sets each gap from the results. With good results the gaps grow (about 3, 8, 20 days and more). After a miss the gap gets short again.
- Library: slice L1 wrote the FSRS-6 formulas in `packages/core/src/practice-fsrs.ts` and tests them against reference values from `ts-fsrs` 6.0.1. The repo does not use `ts-fsrs` (ADR 0003, amendment of slice L1).
- The ledger keeps every review (4.4). Thus a later change of the parameters, or a fit of the parameters to the learner's own history, is a replay. No data migration is necessary.

### 4.4 Grades from practice results

| `conclude` outcome       | FSRS grade |
| ------------------------ | ---------- |
| `solved`                 | Good       |
| `solvedWithHints`        | Hard       |
| `movedOn`, `surrendered` | Again      |
| `dismissed`              | no review  |

- One practice session gives **one review for each step**: the lowest grade for that step in the session.
- No "Easy" grade, because the model grades, not the learner.
- The review is written when the session's last problem for that step concludes. A later problem in the same session for the same step can only lower the grade.

### 4.5 Strength display

Each step shows a ring with 4 levels. The levels come from the FSRS recall chance R (now) and the stability S:

| Level  | Rule                      |
| ------ | ------------------------- |
| New    | complete, no practice yet |
| Weak   | R < 0.8                   |
| Okay   | R ≥ 0.8, and not Strong   |
| Strong | R ≥ 0.9 and S ≥ 14 days   |

The thresholds are named constants in `packages/core`. The step card also shows "Due today", "Due in 3 days" or "Overdue by 2 days", and the number of practice sessions. Steps that are not complete show no ring.

### 4.6 Practice is made when the learner opens it

A due step shows at once (home screen, in the web app `/chat/new`, sidebar, plan view, phone Practice tab). The model writes the problems only when the learner opens the practice. Thus practice that the learner never opens costs no API money.

A practice session from a step stores its source: `practiceSource: {lessonChatId, stepIds}` on the `ChatRecord`. The session's first message holds the step titles, summaries, the step span text (trimmed to a token limit) and the step's propositions (the existing graph context marker). The `problem` tool gets an optional `step` field (a step id from the session's list), so each result maps to a step.

### 4.7 The step card (step click)

A click (desktop, web) or a tap (phone sheet) on a step in the plan view opens a step card:

- the title and summary;
- the strength ring, the due text and the number of practice sessions;
- **Practice this step** (main button);
- **Show in chat**: closes the plan view and scrolls the lesson to the first message of the step span;
- a "Practice whole topic" button sits on the plan view itself.

This puts practice first and keeps the jump to the chat (priority 3) in the same card.

### 4.8 Welcome back

When the learner opens a lesson and its last message is 2 or more days old, a card shows at the top of the lesson:

- the last step (current step), its summary and the next step;
- links to the start of the current step and to the last message;
- **Warm me up**: starts a short practice (at most 3 problems) on the last 1 to 3 steps;
- a close button. The card shows again only after the next gap of 2 or more days.

The card uses no model call. The data is the plan, the step statuses and the timestamps.

Rules of slice L5: "2 or more days" means local calendar days. The limit of 3 problems is `practiceSource.maxProblems`, and the `problem` tool enforces it. The other rules are in issue L5 (`docs/ISSUES.md`).

### 4.9 Streak

Calm design (owner decision). Research summary: Duolingo uses daily streaks, freezes and strong reminders, which the owner thinks is too much. Khan Academy counts weeks. Anki shows a calendar of reviews (the Review Heatmap add-on and the stats screen). GitHub shows a contribution calendar. Design studies (Mobbin's study of 859 streak designs, Smashing Magazine 2026) say that the fear of a lost streak drives most streak designs, and that one missed day does little harm to a habit.

- A **study day** is a local calendar day with at least one learner message in a lesson or at least one concluded practice problem.
- The **streak** is the number of study days in the current run. Each calendar week (Monday to Sunday) has **2 rest days**. A day with no study uses a rest day automatically. The run ends only when a week has a third day with no study. Today does not end the run before it is over.
- Place: the home screen on the desktop, `/chat/new` in the web app (it has no home screen), the Practice tab on the phone.
- A **month calendar** (like the GitHub graph) shows each day's amount of study in 4 shades.
- **Counts**: lessons started, steps complete, practice sessions, problems solved (this week and in total).
- No notifications, no badges, no "you lost your streak" text. When a run ends, the streak shows the new run from 0 and the calendar keeps the old days.
- The day boundary is the learner's local time zone. The client sends its IANA time zone name with each request for the streak.

Decided rules of slice L6 (owner, 2026-12-22: "im good with L6 decisions"):

- A dismissed practice problem is no study.
- "Lessons started" and "Practice sessions" count each session in the week of its first activity. "Problems solved" counts the outcomes `solved` and `solvedWithHints`. "Steps complete" counts the first completion of each step of the lessons that still exist.
- Only the missed days inside the run use rest days. A new run always starts with the full rest days of its week.
- Calendar shades: 0 (no study), 1 (1 to 4 activities), 2 (5 to 14), 3 (15 or more).
- The text "No rest days left this week" is calm enough. It stays.

### 4.10 Onboarding wizard

A full-screen wizard at the first start, one step on each page, with **Skip** on each page and **Back**. It shows again from Settings ("Run setup again").

- Desktop: welcome; model access (add an API key, or sign in to ChatGPT); model slots; dictation key (optional); pair the phone (optional); start the first lesson.
- Web app: welcome; model access (the keys that the web app allows); model slots; dictation key (optional); start the first lesson.
- Phone: welcome; pair with a computer (the existing pairing screen); dictation (on-device or Deepgram); start the first lesson.
- Each page uses the existing settings components. The wizard stores only "done" or "skipped" for each page.

## 5. Where the code goes

| Part                                    | Place                                                                            |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| FSRS, grade map, strength, due, streak  | `packages/core` (pure, tested with mutation testing)                             |
| Step span and step-to-proposition link  | `packages/core` (pure, from the transcript and the graph snapshot)               |
| Review ledger (desktop)                 | `packages/server`, file `<dataDir>/practice/reviews.jsonl`                       |
| Review ledger (web app)                 | `apps/web`, Postgres table `practice_reviews`, through the store hook            |
| Routes                                  | `packages/server` (mounted by the desktop and the web app)                       |
| Step card, ring, due list, streak, card | `packages/ui` (desktop and web), `apps/mobile` (phone)                           |
| Phone data                              | the paired computer through the phone gateway (new GET routes on the allow list) |

New routes:

- `GET /api/practice/steps?lesson=<chatId>`: the steps of one lesson with level, due date and session count.
- `GET /api/practice/due`: the steps across lessons that are due until 2 days from now, most overdue first. Each client keeps the steps of its own local day with `dueToday` (ADR 0003, amendment of slice L3).
- `GET /api/study/summary?tz=<IANA>`: streak, rest days left this week, the month calendar and the counts.
- Practice from a step uses the existing `POST /api/chats` with the new `practiceSource` field.

The phone gateway allow list changes, so each slice that adds a route runs the `security-auditor` agent and updates `.claude/claude-security-guidance.md`.

## 6. Error states (each slice lists its own and tests them)

- The ledger file is missing, empty or has a broken line: skip the broken line, log it, and show the steps that the good lines give.
- A plan changes (a new `plan_init`): a step id that is no longer in the plan keeps its reviews in the ledger but does not show or become due.
- A lesson is deleted: its steps leave the due list. The ledger keeps the lines.
- The phone cannot reach the computer: the due list and the ring show the last known data with "Last updated …", and the practice button says that the computer is needed.
- No model access when the learner opens a practice: the existing setup message shows, and no session is made.
- Practice start fails on the server: a clear message, and no empty practice chat stays in the list.
- A time zone name that is not valid: use UTC and say so in the response.

## 7. Out of scope

- Notifications and reminders.
- Practice across lessons by proposition (the knowledge graph stays as it is).
- Chapters in the plan format.
- The phone solo mode (not released). Its store gets the ledger when solo mode gets sync.

## Sources

- FSRS: https://expertium.github.io/Algorithm.html, https://docs.ankiweb.net/faqs/what-spaced-repetition-algorithm.html, https://github.com/open-spaced-repetition/fsrs4anki/wiki/The-optimal-retention, https://borretti.me/article/implementing-fsrs-in-100-lines
- Streaks: https://mobbin.com/blog/streaks-are-about-losing-a-study-of-859-streak-designs, https://smashingmagazine.com/2026/02/designing-streak-system-ux-psychology/, https://blog.duolingo.com/how-duolingo-streak-builds-habit, https://forums.ankiweb.net/t/beyond-streaks-daily-weekly-anki-goals/62943
