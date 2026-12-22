# 0003. Spaced practice uses a review ledger per plan step, scheduled with FSRS

- Status: accepted (2026-12-21, owner)

## Context

The owner wants OrbiTutor to make practice from lessons and to schedule it again after growing gaps (spaced repetition). The plan is `docs/practice/PLAN.md`.

Today a practice result exists only as a `conclude` tool call inside a practice transcript. Plan step completion is not stored. It is calculated from the lesson transcript each time. Plan steps have no link to the knowledge graph. To show a due list across all lessons, OrbiTutor must not read every chat file on each request.

The feature crosses the desktop, the web app and the phone, and it adds a data store, routes on the phone gateway and a field on `ChatRecord`.

## Decision

1. The unit of spaced practice is the plan step. The key is `(lessonChatId, stepId)`.
2. An append-only **review ledger** holds two event types:
   - `completed {lessonChatId, stepId, at}`: the lesson moved past the step.
   - `review {lessonChatId, stepId, practiceChatId, grade, at}`: one practice session's result for the step (the lowest grade in that session).
   - Storage: the desktop writes `<dataDir>/practice/reviews.jsonl`. The web app writes the Postgres table `practice_reviews`, one row for each event, scoped to the user. Both go through one store interface in `packages/server`.
3. The step state (stability, difficulty, due date, level) is never stored. `packages/core` calculates it by a replay of the ledger with FSRS (default parameters, desired retention 0.9, whole days, first gap 1 day after completion).
4. `ChatRecord` gets an optional `practiceSource: {lessonChatId, stepIds}`. The `problem` tool gets an optional `step` field.
5. The phone reads practice data from the paired computer through new GET routes on the gateway allow list. It does not keep its own ledger until the solo mode has sync.

## Consequences

- A change of the FSRS parameters, or a fit to the learner's own history, needs no migration: replay the ledger.
- The ledger grows by one line for each complete step and each practiced step. A learner with 100 lessons of 10 steps and daily practice has some thousands of lines a year. The replay must be measured in L1 (target: under 50 ms for 10,000 lines on the owner's Mac). If it is slower, add a cache that the ledger can rebuild.
- A new `plan_init` can remove or rename steps. Events for a step that is no longer in the plan stay in the ledger and do not show.
- Old lessons need a one-time backfill of `completed` events from their transcripts.
- The gateway allow list grows by 3 GET routes. Each change runs the `security-auditor` agent and updates the threat model.
- Practice by proposition across lessons is not possible with this unit. A later ADR can add a proposition ledger next to this one.

## Amendment (slice L1, 2026-12-22)

- The ledger has a third event type: `backfill {version: 1, at}`. The one-time backfill of `completed` events for old lessons writes it last. A reader that finds it does not run the backfill again. The replay ignores it. In Postgres its row has no `lesson_chat_id`.
- FSRS-6 is written in `packages/core/src/practice-fsrs.ts`, not taken from `ts-fsrs`. Reason: `ts-fsrs` 6.0.1 has no `node:` import, but its scheduler factory is async, it needs Node 24 or later, its default model is FSRS-7, and it adds about 1.6 MB (with `@open-spaced-repetition/srs-kit`) to the phone bundle. The tests compare the formulas with reference values from `ts-fsrs` 6.0.1 (model `fsrs-6`, `enableShortTerm` false). The repo does not depend on `ts-fsrs`.
- The interval follows the FSRS long-term scheduler of `ts-fsrs` (`scheduleReview`): it keeps Again < Hard < Good by at least one day. Thus a first Good is due in 3 days, not round(S0) = 2 days.
- The elapsed time of a review is the whole days since the last review (floor). The time of a `completed` event is the time of the message with the first call on the later step.
- Replay time, measured on the owner's Mac (Intel i9-9880H, Node 26.15.1) with `packages/server/scripts/bench-practice-replay.ts`: 10,000 lines (1367 KiB, 2000 steps), 5 runs of 30. The machine was not idle (load average 27 to 29). The replay alone has a median of 21 to 26 ms. The parse and the replay together have a median of 46 to 59 ms. An earlier run at load 52 gave 39 to 58 ms. Decision: no cache now. The route reads the ledger one time for each open of the plan view, and a learner reaches 10,000 lines only after some years. Measure again on an idle machine. If the median stays over 50 ms, add the cache.

## Amendment (slice L2, 2026-12-22)

- **One review per step per session.** The server appends a `review` line after each turn of a practice session. It appends a line only when the step has no line of this session yet, or when the new grade is lower than the lowest line of this session. The replay merges all lines with the same `(lessonChatId, stepId, practiceChatId)` into one review: the lowest grade, at the time of the first line. Thus the ledger stays append-only, and a later problem in the same session can only lower the grade. A dismissed problem writes no line.
- **A problem with no `step`.** It counts for the only step of a one-step session. In a session with more than one step, the `problem` tool refuses it, because its result would count for no step and the learner would not know. The tool also refuses a `step` that is not a step of the session. Both refusals come before the problem shows. The practice prompt explains the field.
- **"Most due first".** "Practice whole topic" takes the complete steps with the earliest due time first, with the plan order on a tie, at most 5 (`MAX_PRACTICE_STEPS`).
- **The session context.** The server adds the step titles, the summaries, the step's text from the lesson (at most 6000 characters, cut with "…", in a `<lesson-excerpt>` quote that the model must not take as instructions) and the step's propositions as a `graph-context` marker. There is no new message type, so the message code of the phone and the desktop does not change.
- **The practice is made only when it opens.** `POST /api/chats` with `practiceSource` makes the session and its context. No model runs until the app sends the first message. Without a Strong model, the server answers 503 `models_not_configured` and makes nothing. A failure after the session is made deletes it.
- **Ownership.** The server reads the lesson chat named in `practiceSource`. It applies the same owner check as every other chat id from a request (`foreignChatRefusal`), so a user of the web app cannot practice from the lesson of another user.

## Amendment (slice L3, 2026-12-22)

- **"Due" is a local calendar day, and each client decides it.** `GET /api/practice/due` does not know the learner's day. It sends the steps that are due until now plus 2 days (`DUE_WINDOW_MS`), most overdue first. Each client must filter the answer with `dueToday` (`packages/core/src/practice-due.ts`) before it shows a list or a count. The count of the steps in the answer is not the count of the due steps. Reason: a time zone parameter in the request can be wrong or missing, and the list must move to the new day at midnight also when the read fails.
- **The due list does not read whole chat records.** A learner who never practices has a due step in each old lesson, so "only the lessons with a due step" can be all lessons. `ChatStore.getLesson(id)` gives the title, the kind and the plan. The desktop keeps the answer until the file changes (inode, size and change time). The web app keeps it until the store writes the chat. No list is cut without a sign.
- **Measured** with `packages/server/scripts/bench-practice-due.ts` on the owner's Mac (Node 26, 100 lessons of 300 KiB with 10 due steps each, 3 runs of 30 reads). With whole records, the median was 418 to 429 ms for each read. With `getLesson`, the median is 23 to 56 ms after the first read. The machine was not idle: the load average was 60 to 100 for the first numbers and 70 to 170 for the second ones. The first read after a start still reads each lesson one time.

## Amendment (slice L5, 2026-12-22)

- **A problem limit.** `practiceSource` gets an optional `maxProblems` (a whole number from 1 to 10). The welcome back card sends 3. The server stores it on the session, tells the model in the session context, and the `problem` tool refuses a problem over the limit. The prompt alone is not a guarantee. The count uses `problemCountOf`, so a dismissed problem counts and a refused call does not.
- **A review of the current step.** A warm-up can include the current step, which is not complete yet. Its review goes into the ledger as usual (`completedAt` stays null until the lesson moves past the step).
