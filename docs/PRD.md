# OrbiTutor monorepo: product requirements

## Status

This section is the source of truth for work done and work left in the monorepo. Update it at the end of each logical step. Keep it under 7000 characters. Each app keeps its own detailed history (for example `apps/mobile/docs/PRD.md`, which still describes the time before the monorepo).

Updated 2026-12-21, after the first port branch.

### Done

| Branch                | What                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `feat/port-old-repos` | Pair an iPhone on Windows and Linux (ported from the old desktop fork, `def68242`). 159 related desktop tests pass. |
| PR #34 (merged)       | Threat model, `security-auditor` agent, read-only Bash hook (112 tests), ADR 0001 (who can read learner keys).      |
| PR #34 (merged)       | This PRD, the worktree, port and sandbox rules, the CI gate job, the quality checks and the project agents.         |

### In progress: move from the two old repos into this monorepo

Owner goal (2026-12-21): this monorepo replaces `cnovelles/orbitutor` (desktop fork) and `cnovelles/orbitutor-mobile` (phone). Port every own change, then do all work here. The histories share no commits, so each change is ported by patch with the paths remapped.

Inventory (checked 2026-12-21 against both old repos and their PRs):

| Change                                                                    | State                                                                                                                           |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Desktop: Windows and Linux pairing (`def68242`, old PR #21)               | Ported on `feat/port-old-repos`. The desktop has no other own commit after the split point `88699b3a`.                          |
| Phone: "computer", not "Mac" (old PR #47)                                 | Ported.                                                                                                                         |
| Phone: ChatGPT sign-in, 3 commits (old PR #48)                            | Ported. Its decision is D-024 here.                                                                                             |
| Phone: README (old PR #53)                                                | Ported, with the monorepo setup.                                                                                                |
| Phone: solo slices A to E4 (old PRs #49 to #52, #54)                      | Blocked by the design question below.                                                                                           |
| Phone: slice F plan and the keys decision (`feat/12-f-assistants`, no PR) | Docs only. They depend on the solo slices' docs, so they come after them. The keys decision becomes D-028, limited by ADR 0001. |
| Phone: `perf/24-d-sliding-window`                                         | Not ported: the owner decided not to merge the custom scroll window.                                                            |
| Upstream LearnHarness branches in the desktop clone                       | Not ours. Upstream syncs are paused.                                                                                            |

Design question for slices A to E4 (needs the owner's approval, `apps/desktop/AGENTS.md`): the phone's lesson engine bundles the desktop's ChatGPT stream (`apps/desktop/src/agent/chatgpt-stream.ts`), and `apps/mobile` must not depend on `apps/desktop`. Proposal: move the stream into `packages/server` with its bridge passed in as a parameter, then point `apps/mobile/scripts/solo-engine/build.cjs` at `packages/server` and `packages/core`.

After the port: close the old PRs with a link to the monorepo PR, archive the two old repos (owner's yes first), and point the docs and memory at this repo.

### Next

1. Open a PR for `feat/port-old-repos` and check CI. The owner has push access; work goes on feature branches, never straight to `main`.
2. Get the solo engine design approved, then port slices A to E4, then slice F and the keys decision.
3. Close and archive the old repos (owner's yes first).
4. The one-time quality audit (`docs/ISSUES.md`, issue Q1).
5. Evals for the agent setup (issue Q2): waits for the owner's cost limit.
6. The required check and branch protection (issue Q3): needs a repo owner.
7. Open setup questions for the owner: when the full suite runs, and the performance budgets (load time, frame time, memory).
8. Web app follow-ups from ADR 0001: the KEK in a key management service, a log of each key use, the privacy text.
9. Web app accounts with a paid subscription to OrbiTutor's own model access (owner plan, 2026-12-21). Add its threats to the threat model first.

### Decisions (owner)

- 2026-12-21: one monorepo for the apps and the website, with this repo's CI.
- 2026-12-21: ADR 0001. Phone and desktop: nobody but the learner can read the keys. Web app: keys encrypted at rest, decrypted in memory for one request, described plainly to users.
- 2026-12-21: a separate `security-auditor` agent for security-sensitive changes, with a read-only Bash hook.
- 2026-12-21: decisions that cross apps go in `docs/adr/`.
- 2026-12-21: this monorepo replaces the two old repos. Work goes on feature branches with a PR.

### Known risks

- The read-only hook is a hand-written shell parser. Four review rounds found bypasses. The operating-system sandbox or a container must be the main guard (`AGENTS.md`, "Agents").
- No branch protection on `main` is visible to the owner's account. The new `CI passed` job is ready to be the one required check (issue Q3).
- `npm run quality:mutate` runs StrykerJS in place. A crash can leave a mutant in a source file; the script warns, and `git status` shows it.
- Phone build 52 on TestFlight expires before 2027-03-03. Uploads from April 2027 need Xcode 27, which needs Apple silicon; the owner's Mac is Intel.

## Context

OrbiTutor is a tutor app for learners. The desktop app (Electron and Next.js), the iPhone app (Expo) and the multi-user web app share one core, one Node app layer and one React app layer. `AGENTS.md` describes the workspaces and their rules; `docs/DEVELOPMENT.md` describes how to run them.

## Goals and non-goals

- Goal: one repo where a change to the shared core is tested against every app that uses it.
- Goal: the learner's keys and data stay safe (`.claude/claude-security-guidance.md`, ADR 0001).
- Non-goal: upstream LearnHarness syncs (paused since 2026-12-07).
