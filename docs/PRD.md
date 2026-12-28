# OrbiTutor monorepo: product requirements

## Status

This section is the source of truth for work done and work left in the monorepo. Update it at the end of each logical step. Keep it under 7000 characters. Each app keeps its own detailed history (for example `apps/mobile/docs/PRD.md`, which still describes the time before the monorepo).

Updated 2026-12-27. Owner rule: the learning slices merge into the integration branch `feat/learning`, which the owner tests and then merges into `main`.

### Done

| Branch                               | What                                                                                                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR #37 (merged into `feat/learning`) | Slice L6: the calm streak, the study calendar and the counts (with "steps complete" from the L1 ledger) in all three apps. The owner accepted its rules (2026-12-22).                                              |
| PR #39 (merged)                      | Slice L8: the phone's onboarding wizard and "Run setup again" in Settings (D-029). Open: the Simulator check on the SE and Pro Max sizes (needs the owner's device approval). State: issue L8 in `docs/ISSUES.md`. |
| PR #38 (merged)                      | Slice L7: the onboarding wizard for the desktop and the web app (ADR 0004). It replaces the web app's old first-run screen. State: issue L7 in `docs/ISSUES.md`.                                                   |
| PR #35 (merged)                      | The whole port of the two old repos (merge `629a42da`). CI 21/21. Simulator: a paired lesson passes on iPhone 17 (x86_64); solo mode not run (needs a real key).                                                   |
| PR #34 (merged)                      | Threat model, `security-auditor` agent, read-only Bash hook (112 tests), ADR 0001 (who can read learner keys).                                                                                                     |
| PR #34 (merged)                      | This PRD, the worktree, port and sandbox rules, the CI gate job, the quality checks and the project agents.                                                                                                        |

The port of the two old repos is done (PR #35). Its inventory is in "Port history" below.

### Next

1. Learning features (owner's main priority): issues L1 to L8 in `docs/ISSUES.md`, design `docs/practice/PLAN.md`, ADR 0003. All slices are done and merged. L1 (PR #40), L7 and L8 are on `main`. On `feat/learning`: L2 (PR #44), L3 (PR #47), L4 (PR #45), L5 (PR #46), L6 (PR #37), the phone's plan graph fit (PR #42) and the transcript that follows a reply (PR #48). The state of each slice is in its issue. The whole branch was checked in the real apps: the desktop server in Chrome, the web app with two users, and the iPhone 17 Simulator. The whole web Playwright suite passed on GitHub (throwaway PR #51). The full CI passed on 9b137ca8, with the Mac build (run 51245809220). PR #49 and PR #50 fix what that check found: two quick taps made two practices, and the web app showed no due list and no study days (they are now on its `/chat/new`). **Next: the owner tests `feat/learning` with `docs/practice/OWNER-TEST.md`, then merges it into `main`.** The Tab key now reaches the due rows and the study days (issue L3, branch `fix/keyboard-and-chat-messages`). A saved or shown provider error has no part of a key (issue L5, branch `fix/provider-error-storage`). Open: a text size change while the phone app is open does not always show at once (issue L5).
2. Slice F (the assistants on the phone) and slice D (two-way sync) are the next phone work, in `apps/mobile/docs/ISSUES.md`. Never release the solo version without two-way sync.
3. Close the old PRs (`cnovelles/orbitutor` #21, `cnovelles/orbitutor-mobile` #47 to #54) and archive the two old repos (owner's yes first).
4. The one-time quality audit (`docs/ISSUES.md`, issue Q1).
5. Evals for the agent setup (issue Q2): waits for the owner's cost limit.
6. The required check and branch protection (issue Q3): needs a repo owner.
7. Open setup questions for the owner: the performance budgets (load time, frame time, memory).
8. Web app follow-ups from ADR 0001: the KEK in a key management service, a log of each key use, the privacy text.
9. Web app accounts with a paid subscription to OrbiTutor's own model access (owner plan, 2026-12-21). Add its threats to the threat model first.

### Decisions (owner)

- 2026-12-21: one monorepo for the apps and the website, with this repo's CI.
- 2026-12-21: ADR 0001. Phone and desktop: nobody but the learner can read the keys. Web app: keys encrypted at rest, decrypted in memory for one request, described plainly to users.
- 2026-12-21: a separate `security-auditor` agent for security-sensitive changes, with a read-only Bash hook.
- 2026-12-21: decisions that cross apps go in `docs/adr/`.
- 2026-12-21: ADR 0002. The ChatGPT stream is shared in `packages/server`; each app gives it a bridge.
- 2026-12-21: this monorepo replaces the two old repos. Work goes on feature branches with a PR.
- 2026-12-21: ADR 0003. Spaced practice per plan step with FSRS and a review ledger, in all three apps.
- 2026-12-24: speed rules for agents (`AGENTS.md`, "Speed of the checks"; `scripts/heavy.sh`). A test with 12 agent runs (two rounds with the old rules, two with the new ones) gave the same hidden check results, 59% less agent time and 38% fewer tokens. Open: one full test run still overloads the owner's Mac.

### Known risks

- A failing assert on a page element (`assert.equal(element, null)`) can use all memory (87 GB seen). `scripts/test/dom-assert-guard.mjs` guards the ui, web and desktop tests, but it is a second guard: compare a boolean, a text or a count (`AGENTS.md`).
- The read-only hook is a hand-written shell parser. Four review rounds found bypasses. The operating-system sandbox or a container must be the main guard (`AGENTS.md`, "Agents").
- No branch protection on `main` is visible to the owner's account. The new `CI passed` job is ready to be the one required check (issue Q3).
- `npm run quality:mutate` runs StrykerJS in place. A crash can leave a mutant in a source file; the script warns, and `git status` shows it.
- Solo mode was not checked on the Simulator after the port: it needs a ChatGPT sign-in or a real key, and it has no fake provider.
- Phone build 52 on TestFlight expires before 2027-03-03. Uploads from April 2027 need Xcode 27, which needs Apple silicon; the owner's Mac is Intel.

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
