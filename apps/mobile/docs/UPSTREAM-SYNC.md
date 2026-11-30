# Upstream sync and GitHub fork (handoff)

Last update: 2026-11-29 (branch protection). Before: 2026-11-14. Read with `docs/PRD.md` (Status) and `docs/ISSUES.md`.

## GitHub fork

- Account: `cnovelles`. Fork: https://github.com/cnovelles/learnharness (public). Git remote `fork` in `~/Development/learnharness`. `origin` stays the upstream author's repository: never push there.
- Commit email for both repos: `278555343+cnovelles@users.noreply.github.com` (set in each repo's local git config). Never commit with a personal Gmail address. Do not add Co-Authored-By or "Generated with Claude Code" lines (global CLAUDE.md rule).
- Pushed: `mobile/phone-access` at `c6e79ca` (issue 05 slice 0). PR: https://github.com/cnovelles/learnharness/pull/1 into the fork's `main` (upstream v0.6.1, `cb25c8e`). Mergeable.
- Actions are on. All 5 checks passed for `82fdb3e` (typecheck, tests, lint; phone gateway integration; standalone builds for mac-arm64, linux-x64, windows-x64).
- The release workflows ("Desktop release" on `v*` tags, "Notify website" on releases) stay on (user decision). Never push a `v*` tag or publish a release on the fork.

## Branch protection (2026-11-29, D-020)

The fork has GitHub rulesets. They apply to everyone, the owner and Claude sessions included:

- `main` and `mobile/phone-access`: no direct push, a PR is required; the checks "Typecheck, tests, lint" and "Phone gateway integration" must pass; no force push; no deletion. Other people also need the owner's approval.
- Tags `v*`: nobody can create, move or delete them. This enforces the rule "never push a `v*` tag on the fork".
- Workflows on a PR from an outside contributor wait for the owner's approval.

What this changes for a sync:

- A force push to `mobile/phone-access` is blocked, so a sync cannot rebase that branch in place (the v0.7.0 method). Do the next sync on a new branch (for example `sync/v0.8.0`) and open a PR into `mobile/phone-access`. The PR merges the upstream tag; it does not replace the branch history.
- A fix to the fork also goes through a PR into `mobile/phone-access`.
- The checks run only when GitHub Actions runs on the fork. On 2026-11-29 a manual CI start returned "Actions has been disabled for this repository" (the last fork CI run was on 2026-11-19), and PR #2 had no checks. Until the owner turns Actions on again, no PR can merge into the protected fork branches.

## Upstream v0.6.1 sync (done)

- Merge commit `48339e9`, merged into `mobile/phone-access` as `5a7a216`. The sync worktree and branch are removed.
- The fork keeps the gateway stop inside `killServer()` (upstream tests expect 1 `before-quit` listener) and reads the app version lazily.

## Next upstream update

1. `git fetch origin --tags`, then a trial merge in a temporary worktree (git 2.21 has no `merge-tree --write-tree`).
2. Merge into `mobile/phone-access`, then `npm ci`, `npm test`, `npm run typecheck`, `npm run lint`, `npm run test:phone-integration`.
3. Push to `fork` and check the CI on PR #1.
