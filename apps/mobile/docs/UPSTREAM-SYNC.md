# Upstream sync and GitHub fork (handoff)

## Monorepo (2026-12-05)

The desktop fork and the phone app are now one repo (`apps/desktop`, `apps/mobile`, `apps/website`, `packages/core`), with both histories kept. The desktop's pure core (`src/core/`, `components/session-core.ts`, `lib/svg-image-source.ts`) moved to `packages/core/src/` as the `@orbitutor/core` package, and every desktop import of those files now names `@orbitutor/core`. The sections below this one describe the two-repo setup before the monorepo; keep them as history.

An upstream commit cannot merge as it is, because its files are at the old paths. Sync with the script at the monorepo root:

```bash
nix develop            # gives git-filter-repo
npm run sync-upstream  # or: npm run sync-upstream -- <upstream branch>
```

`scripts/sync-upstream.sh` clones upstream LearnHarness, rewrites its history with the same `git filter-repo` rules as the monorepo merge (core files to `packages/core/src/`, the rest to `apps/desktop/`), merges it into a new branch `sync/upstream-<date>`, and runs `scripts/codemod-core-imports.ts` so that new upstream imports of `../src/core` name `@orbitutor/core`. The rewrite gives the same commit IDs for the same upstream commits, so each sync merges on top of the last one. A trial on 2026-12-05 found the merge base and 57 new upstream commits, with 4 conflicts from the fork's own changes (`source-folder-tree.tsx`, `docs/plugin-api/README.md`, `package.json`, `automatic-updates.test.ts`).

On a conflict, the script stops. Resolve it, commit, run `node scripts/codemod-core-imports.ts` and commit the result. Expect extra conflicts on import lines in files that upstream changed near their imports: take upstream's change and keep the `@orbitutor/core` path. Then run, from the root: `npm ci`, `npm run typecheck`, `npm test`, `npm run lint`, and `npm run test:phone-integration -w apps/desktop`.

The monorepo has no upstream tags. Desktop releases keep plain `v<version>` tags (they start the "Desktop release" workflow); the phone app's release-please tags are `mobile-v<version>`.

Last update: 2026-11-29 (branch protection). Before: 2026-11-14. Read with `docs/PRD.md` (Status) and `docs/ISSUES.md`.

## GitHub fork

- Account: `cnovelles`. Fork: https://github.com/cnovelles/orbitutor (public). Git remote `fork` in `~/Development/orbitutor`. `origin` stays the upstream author's repository: never push there.
- Commit email for both repos: `278555343+cnovelles@users.noreply.github.com` (set in each repo's local git config). Never commit with a personal Gmail address. Do not add Co-Authored-By or "Generated with Claude Code" lines (global CLAUDE.md rule).
- Pushed: `mobile/phone-access` at `c6e79ca` (issue 05 slice 0). PR: https://github.com/cnovelles/orbitutor/pull/1 into the fork's `main` (upstream v0.6.1, `cb25c8e`). Mergeable.
- Actions are on. All 5 checks passed for `82fdb3e` (typecheck, tests, lint; phone gateway integration; standalone builds for mac-arm64, linux-x64, windows-x64).
- The release workflows ("Desktop release" on `v*` tags, "Notify website" on releases) stay on (user decision). Never push a `v*` tag by hand. Since D-021 (2026-11-29), a merged release-please PR makes the fork's `v*` tag and a draft release. Never publish a release on the fork before the Mac signing exists. At each upstream sync, keep the fork side of `version` and `homepage` in `package.json` and `publish.owner` in `electron-builder.yml` (fork `docs/fork-releases.md`).

## Branch protection (2026-11-29, D-020)

The fork has GitHub rulesets. They apply to everyone, the owner and Claude sessions included:

- `main` and `mobile/phone-access`: no direct push, a PR is required; the checks "Typecheck, tests, lint" and "Phone gateway integration" must pass; no force push; no deletion. Other people also need the owner's approval.
- Tags `v*`: nobody can move or delete them. Since 2026-11-30 a new `v*` tag is permitted, so that release-please can make it (D-021). Do not push a `v*` tag by hand.
- Workflows on a PR from an outside contributor wait for the owner's approval.

What this changes for a sync:

- A force push to `mobile/phone-access` is blocked, so a sync cannot rebase that branch in place (the v0.7.0 method). Do the next sync on a new branch (for example `sync/v0.8.0`) and open a PR into `mobile/phone-access`. The PR merges the upstream tag; it does not replace the branch history.
- A fix to the fork also goes through a PR into `mobile/phone-access`.
- The checks run only when GitHub Actions runs on the fork. On 2026-11-29 a manual CI start returned "Actions has been disabled for this repository" (the last fork CI run was on 2026-11-19), and PR #2 had no checks. Until the owner turns Actions on again, no PR can merge into the protected fork branches. (Actions ran again on the fork from 2026-11-29.)

## Upstream tags (local clone)

Upstream and the fork both use `v<version>` tags, and the two version lines are different (D-021). Upstream `v0.8.0` and fork `v0.8.0` are thus different commits with the same name. To keep them apart, the local clone stores upstream tags under `upstream/` (for example `upstream/v0.7.0`). The plain `v*` tags are the fork's tags.

- Setup (done in `~/Development/orbitutor` on 2026-11-30; do it again in each new clone):
  ```bash
  git config remote.origin.tagOpt --no-tags
  git config --add remote.origin.fetch '+refs/tags/*:refs/tags/upstream/*'
  git fetch origin
  ```
- Do not run `git fetch origin --tags`. It writes upstream tags without the prefix, and they then collide with fork tags.
- Do not push with `--tags` or `--follow-tags` to `fork`. This pushes the `upstream/*` copies to the public fork.
- Use `upstream/vX.Y.Z` for each upstream version in a sync, for example `git merge upstream/v0.8.0`.

## Upstream v0.6.1 sync (done)

- Merge commit `48339e9`, merged into `mobile/phone-access` as `5a7a216`. The sync worktree and branch are removed.
- The fork keeps the gateway stop inside `killServer()` (upstream tests expect 1 `before-quit` listener) and reads the app version lazily.

## Next upstream update

1. `git fetch origin`, then a trial merge in a temporary worktree (git 2.21 has no `merge-tree --write-tree`).
2. Merge into `mobile/phone-access`, then `npm ci`, `npm test`, `npm run typecheck`, `npm run lint`, `npm run test:phone-integration`.
3. Push to `fork` and check the CI on PR #1.
