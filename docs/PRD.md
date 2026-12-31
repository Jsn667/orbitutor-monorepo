# OrbiTutor monorepo: product requirements

## Status

This section is the source of truth for work done and work left in the monorepo. Update it at the end of each logical step. Keep it under 7000 characters. Move old facts to "History". Each app keeps its own detailed history (for example `apps/mobile/docs/PRD.md`).

Updated 2026-12-30.

**Branches.** `main` has the port of the two old repos and the slices L1, L7 and L8. `feat/learning` is the integration branch (`39a01783`). The owner tests it and then decides the merge into `main`.

### Done on `feat/learning`, not on `main`

- Learning slices L2 to L6 (PRs #44, #47, #45, #46, #37), the phone plan graph (#42) and the transcript that follows a reply (#48). State of each slice: `docs/ISSUES.md`.
- Fixes: large text on the phone (#57), Tab key and chat texts (#58), fixed texts for provider errors (#59), heavy command wait (#61), mutation tests on changed lines only (#65).
- Phone slice F1 (#60): research, demo and figure assistants in lessons on the phone, the search keys, and a page reader for public HTTPS addresses only (D-030, D-031). It needs a new native build (`modules/page-reader`, `modules/app-guards`). Not checked on a real iPhone.
- Sync design (ADR 0005, #56) and slice S1, the merge rules and the parser (#63).
- Sync S2 (#68) and S3 (#67), the stores of the desktop and the phone. No learner can sync yet. A deleted lesson on the desktop now stays in a Trash for 30 days of use. The Trash has no screen until S7. The phone store has schema version 2, and an older phone app cannot open it.
- Sync S8 (#69): practice, the due list, folders, rename, move and delete on the phone alone. The owner approved its texts. A crash of the phone app after a graph update is fixed.
- Sync S4, part 1 (#71): the desktop sync service for lessons and pictures. No phone can reach the routes before S5.
- Page network policy (ADR 0007, #64): the desktop and web pages limit images, media, fonts and styles. A diagram cannot load remote content.
- Demo network block (ADR 0006, #62): desktop and web demos have the policy of the phone. A demo that needs data from the internet stops and shows a message. A demo that only misses a part shows a small line.

Checks: a full CI run on `39a01783` is run 52766263188. It is not complete yet. Read its result before the merge into `main`.

Not checked on a real iPhone: the change to schema version 2, its copy, `VACUUM`, the time of the hashes, and S8 (`docs/ISSUES.md`, section S).

### In progress

- Sync S4, part 2, on `feat/sync-s4-part2`: graph, folders, practice, delete request with the version, "Remove device".
- A small PR for `needsContinuation` and the due list, on `fix/desktop-continue-and-due-list`.

### Next

1. The owner tests `feat/learning` with `docs/practice/OWNER-TEST.md`, then decides the merge into `main`.
2. Sync (ADR 0005, "Slices"): finish S4, then S5, S6, S7 and S9. Never release the solo version of the phone without two-way sync.
3. F2: pictures and PDFs on the phone (`apps/mobile/docs/ISSUES.md`, issue 12).
4. A new native build for the owner's iPhone, for F1 and later for F2.
5. Move the releases to the monorepo (`docs/ISSUES.md`, issue R1). Release 0.9.1 is on hold until this is done.
6. Before the web app has real users: the `Connection-Allowlist` route (issue W1) and the ADR 0001 follow-ups (the KEK in a key management service, a log of each key use, the privacy text).
7. Close the old PRs (`cnovelles/orbitutor` #21, `cnovelles/orbitutor-mobile` #46 to #54). Archive the two old repos only after issue R1 and with the owner's yes.
8. The quality audit (Q1), the evals for the agent setup (Q2, waits for the owner's cost limit) and branch protection (Q3, needs a repo admin).
9. Later: web app accounts with a paid subscription to OrbiTutor's own model access. Add its threats to the threat model first.
10. Open question for the owner: the performance budgets (load time, frame time, memory).

### Decisions (owner)

- 2026-12-28: the row menu for practice sessions on the phone comes with S7.
- 2026-12-28: no new desktop or phone release yet (0.9.1 is on hold). The whole process moves to this monorepo first. All changes go into this repo. Nothing new goes into the two old repos.
- 2026-12-27: the demo network block and its cost (ADR 0006). The five sync decisions (ADR 0005). The plan of phone slice F and its network rule.
- 2026-12-24: speed rules for agents (`AGENTS.md`, "Speed of the checks").
- 2026-12-21: one monorepo, ADR 0001 (learner keys), ADR 0002 (shared ChatGPT stream and solo engine), ADR 0003 (spaced practice), a `security-auditor` agent. Work goes on feature branches with a PR.

### Known risks

- A failing assert on a page element can use all memory. Compare a boolean, a text or a count (`AGENTS.md`).
- The read-only hook is a hand-written shell parser with known weak points. An OS sandbox or a container must be the main guard (`AGENTS.md`, "Agents").
- No branch protection on `main` is visible to the owner's account (Q3).
- `.claude/claude-security-guidance.md` has 8165 of 8192 bytes. See issue M3.
- Solo mode needs a ChatGPT sign-in or a real key on the Simulator. It has no fake provider.
- Phone build 52 on TestFlight expires before 2027-03-03. Uploads from April 2027 need Xcode 27, which needs Apple silicon. The owner's Mac is Intel.

## History

State up to 2026-12-28:

- PR #34: threat model, `security-auditor` agent, read-only Bash hook, ADR 0001, this PRD, the worktree, port and sandbox rules, the CI gate job, the quality checks and the project agents.
- PR #35 (merge `629a42da`): the port of the two old repos. CI 21/21. A paired lesson passed on the iPhone 17 Simulator. Solo mode was not run.
- PR #38: the onboarding wizard for the desktop and the web app (ADR 0004). PR #39: the phone's wizard and "Run setup again" (D-029). PR #40: slice L1.
- The learning slices were checked in the real apps: the desktop server in Chrome, the web app with two users, and the iPhone 17 Simulator. The whole web Playwright suite passed on GitHub (throwaway PR #51). The full CI passed on `9b137ca8`, with the Mac build (run 51245809220). PR #49 and PR #50 fixed two findings of that check.
- The owner accepted the rules of the calm streak and the study calendar on 2026-12-22.
- The speed rules test (12 agent runs): the same hidden check results, 59% less agent time and 38% fewer tokens with the new rules. One full test run still overloads the owner's Mac.
- PR #62 merged when the Mac build job of its CI run was cancelled. Thus that run did not pass as a whole (run 52373990356). A later full run on `6cf1b18e` is run 52376911358.
- PR #66 updated the status and the issues after the S1 and network merges. PR #70 did the same after S2 and S3.
- The full CI run on `6cf999bd` (run 52436730216) did not pass as a whole: the Mac build job was cancelled. No other job failed.

## Port history

Owner goal (2026-12-21): this monorepo replaces `cnovelles/orbitutor` (desktop fork) and `cnovelles/orbitutor-mobile` (phone). Port every own change, then do all work here. The histories share no commits, so each change is ported by patch with the paths remapped.

Inventory (checked 2026-12-21 against both old repos and their PRs):

| Change                                                                    | State                                                                                  |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Desktop: Windows and Linux pairing (`def68242`, old PR #21)               | Ported (PR #35). The desktop has no other own commit after the split point `88699b3a`. |
| Phone: "computer", not "Mac" (old PR #47)                                 | Ported.                                                                                |
| Phone: ChatGPT sign-in, 3 commits (old PR #48)                            | Ported. Its decision is D-024 here.                                                    |
| Phone: README (old PR #53)                                                | Ported, with the monorepo setup.                                                       |
| Phone: solo slices A to E4 (old PRs #49 to #52, #54)                      | Ported. The engine now builds from `packages/server` and `packages/core` (ADR 0002).   |
| Phone: slice F plan and the keys decision (`feat/12-f-assistants`, no PR) | Ported. The keys decision is D-028, limited by ADR 0001.                               |
| Phone: `perf/24-d-sliding-window`                                         | Not ported: the owner decided not to merge the custom scroll window.                   |
| Upstream LearnHarness branches in the desktop clone                       | Not ours. Upstream syncs are paused.                                                   |

The solo engine design is decided: ADR 0002 (owner, 2026-12-21).

After the port: close the old PRs with a link to the monorepo PR, archive the two old repos (owner's yes first), and point the docs and memory at this repo.

## Context

OrbiTutor is a tutor app for learners. The desktop app (Electron and Next.js), the iPhone app (Expo) and the multi-user web app share one core, one Node app layer and one React app layer. `AGENTS.md` describes the workspaces and their rules; `docs/DEVELOPMENT.md` describes how to run them.

## Goals and non-goals

- Goal: one repo where a change to the shared core is tested against every app that uses it.
- Goal: the learner's keys and data stay safe (`.claude/claude-security-guidance.md`, ADR 0001).
- Non-goal: upstream LearnHarness syncs (paused since 2026-12-07).

## Learning features

The owner's priorities, highest first: spaced practice from lessons, a calm streak, a step click that shows the step in the chat, and an onboarding wizard. All three apps get each feature in the same slice. The design is `docs/practice/PLAN.md`, the data decision is ADR 0003, and the slices are issues L1 to L8 in `docs/ISSUES.md`.
