# 0001. Who can read a learner's provider keys

- Status: accepted (2026-12-21)
- Supersedes: the keys decision of the old phone repo (`cnovelles/orbitutor-mobile`, D-027 "Nobody but the learner can read the learner's keys", 2026-12-08). That rule applied to all apps. This record keeps it for the phone and the desktop, and adds a different rule for the web app.

## Context

Learners use their own API keys and sign-in tokens for model providers (bring your own key). The apps keep these keys in different places:

- **Phone:** the iOS Keychain of that iPhone (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`). The key goes only to its own provider.
- **Desktop:** `auth.json` in the app's data folder (mode 0600). The key goes only to its own provider.
- **Web app (`apps/web`):** the server calls the provider for the user, so the server must have the key in plain text for each call. The keys are in Postgres, encrypted per user (`apps/web/server/crypto.ts`: a data key per user, AES-256-GCM, wrapped by `ORBITUTOR_KEK_V<n>`). The tables `user_deks` and `user_secrets` have row-level security and are deleted with the account.

Encryption at rest protects the keys if someone steals the database or a backup. It cannot protect them from the running server, so the people who operate the server could read them. Every hosted service that calls a provider with the user's key works this way. Thus the old rule ("nobody but the learner can read the keys") cannot be true for the web app.

The web app will also offer accounts with a paid subscription to OrbiTutor's own model access. Subscribers bring no keys, so the server stores no provider keys for them.

## Decision

**Phone and desktop:** nobody but the learner can read the learner's keys.

- A key stays on the device and goes only to its own provider.
- OrbiTutor has no server that receives keys, and no analytics or crash reports.
- A paired phone cannot read the computer's keys. Sync never sends a key.
- Research pages, demos and figures never get a key, a token or a cookie.

**Web app:** the server keeps keys, and it limits who and what can use them.

1. A key is encrypted at rest with the user's data key. It is decrypted only in memory, for one request to that key's own provider.
2. A key never goes to a log, an error text, analytics, a page, a demo or another provider. The API returns only a masked key.
3. Only the user's own requests can use the key (`withUser`, row-level security, fail closed).
4. The user can delete a key at any time. Account deletion deletes all keys (`ON DELETE CASCADE`).
5. The privacy text tells users plainly that the server stores their keys encrypted and uses them to call their provider for them, and that people who operate the server could technically read them.
6. Subscribers use OrbiTutor's own provider keys. Those keys are server secrets: never in the database, never sent to a browser.

## Consequences

- The phone and the desktop keep the stronger promise. The web app makes a weaker promise, and it says so to users.
- Follow-up work, one issue each:
  - Move the KEK out of an environment variable into a key management service, so that a leak of the database together with the server's environment gives no keys.
  - Log each use of a decrypted key (user, provider, time), never the key itself.
  - Keep production access to a small, named group.
  - Write the privacy text of item 5.
  - Add the subscription threats to `.claude/claude-security-guidance.md` when that work starts: payments, usage limits, and abuse of OrbiTutor's keys.
- The threat model (`.claude/claude-security-guidance.md`) states both rules. The security-auditor agent checks changes against them.
