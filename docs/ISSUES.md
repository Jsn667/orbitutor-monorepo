# Open issues (local list)

The owner's GitHub account can read this repo but cannot open issues in it. Thus the issues for the monorepo setup are kept here. Move each one to GitHub issues when there is write access, and delete it here.

## Q1. One-time quality audit

The monorepo has the quality checks now (`AGENTS.md`, "Limits" and "Mutation testing"). It has no baseline for its existing code yet. Do the audit once; do not fix everything in one PR.

Acceptance criteria:

1. `docs/AUDIT-<date>.md` records:
   - the mutation score of each `packages/core` module (`npm run quality:mutate`, run in the background: about 2–3 minutes for a small file on the owner's Mac);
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
3. Confirm on the first CI run that the web bundle budget (`scripts/quality/bundle-budget.json`, measured on macOS) matches the Linux build. If the Linux build is larger, set the budget from the CI number, with the reason in the PR.
