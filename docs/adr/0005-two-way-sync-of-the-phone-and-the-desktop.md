# 0005. The phone starts each sync, and the desktop merges

- Status: proposed (2026-12-24, issue 10 and slice D of issue 12 in `apps/mobile/docs/ISSUES.md`; the owner reviews it with the PR)

## Context

The phone can teach lessons without a computer. It is not released for that use until sync works in both directions. The owner fixed these rules:

- **Phone first.** A learner has lessons on the phone, installs the desktop app later and pairs. All lessons and the knowledge graph come to the computer.
- **Computer first.** All desktop lessons and the graph come to the phone.
- No lesson is lost, and none is repeated. A permanent connection is not necessary.
- API keys and sign-in tokens never sync.

Facts in the code that shape the design:

| Fact | Where | Effect |
| --- | --- | --- |
| The desktop has no change log, no revision number and no record of deletes | `packages/server/src/store/chats.ts` | Sync must compare states. Deletes need new desktop work |
| Messages are not only appended. Compaction inserts a marker in the middle, and the invert switch changes a message in place | `packages/server/src/server/compaction.ts`, `routes/chats/[id]/artifact-ui.ts` | A simple "append the missing messages" is wrong |
| Graph lines have no id of their own. Deletes and `simplifyChains` rewrite whole files | `packages/core/src/graph.ts`, `graph-deletion.ts` | A "union by id" brings deleted lines back |
| The phone outbox has no entry for folders or the review ledger, and the phone has neither store | `apps/mobile/src/store/` | The phone needs new stores first |
| The mirror copies only opened lessons. The solo screens show only lessons with the origin `local` | `mirror.ts`, `solo/local-fetch.ts` | Synced lessons need a new origin |
| The gateway does not tell the server which phone calls | `apps/desktop/electron/phone-access.cjs` | The gateway must add the device id |

## Options

**A. Compare the states. The phone starts, the desktop merges (recommended).** The desktop sends a list of its records with a hash for each one. The phone sends each record that is different. The desktop merges it with its own record and answers with the result. The phone copies the result.

**B. A log of operations on both sides (or a CRDT).** Each change becomes an entry with an order. Each side sends the entries that the other side does not have.

**C. The newest copy wins.** Each side sends whole records, and the later `updatedAt` wins. A shared iCloud folder is a variant of this option.

| | A. Compare states | B. Operation log | C. Newest wins |
| --- | --- | --- | --- |
| Quality | Keeps both versions of a lesson that changed on both devices | The same, with finer merges in one lesson | Loses the older version |
| A wrong clock | Cannot select a wrong version | Safe with logical clocks | Loses data |
| Old data | Works with no migration | Needs a migration of each store | Works |
| A missed entry or a restored backup | The next comparison finds and repairs it | A silent, permanent difference | Can replace new data with old data |
| Effect on current code | New sync code, delete records, and one hook in the graph rewrite | Every writer on the desktop must write the log, also future writers | Small |
| Maintenance | One set of pure merge functions | The log, its format, its compaction and its replay | Small, but the defects stay |
| Cost at run time | Hashes of all records, with a cache | Small messages | Whole records |

**Recommendation: option A.** The data is small (the largest measured lesson is 2.1 MB, the graph is 160 KB). Thus the main benefit of B, small messages, is worth little. B also makes each future writer a possible cause of silent data loss. Option C breaks "no lesson is lost".

**The desktop merges, not the phone.** A phone could download, merge and upload with "write only if nothing changed". But then a phone could replace a lesson on the computer with less content. When the desktop merges, no lesson request can remove a message. Only an explicit delete can.

## Decision

### 1. Protocol

A sync runs only while the phone app is open. It starts when the app opens, some minutes after the last one, after a turn ends, and on "Sync now". Only one sync runs at a time on the phone.

| Step | Request | What occurs |
| --- | --- | --- |
| 1 | `GET /phone/v1/ping` | The answer has a new field, `sync: 1`. No field means that the desktop is too old |
| 2 | `GET /api/sync/manifest` | The data folder id, the computer's time and the schema versions. `{id, hash, busy}` for each lesson, and the deletes. One hash each for the graph, folders, review ledger and settings |
| 3 | `POST /api/sync/lessons/<id>/delete` | The phone sends its deletes |
| 4 | `PUT /api/sync/images/<sha256>` | Images that the desktop does not have go to a staging folder |
| 5 | `POST /api/sync/lessons/<id>` | The phone sends one lesson without image bytes. The desktop merges and answers with the hash and **the id where the phone's version is now** |
| 6 | `GET /api/sync/lessons/<id>` | The phone gets each result that is different from its own copy |
| 7 | `POST /api/sync/graph`, then `/organization`, `/practice`, `/settings` | The same pattern: send, merge, get the result. Lessons go first, because the graph and the ledger point to lessons |

Rules for all steps:

- The phone sends one lesson in one request. A lesson that is too large for the gateway limit (26 MB) stays on its device, with a message.
- Each request can be repeated. A second identical request changes nothing and gets the same answer.
- The desktop checks "is it busy?", merges and writes in one block with no `await`. Thus no turn can start between the check and the write.
- The sync service keeps no state for each phone. The phone keeps a **base** for each data folder id: the last common title, folders and settings, and the last common hashes.
- The base makes the comparison fast and settles titles, folders and settings. **It never permits a delete or the removal of a message.** The merge rules do that alone.

### 2. Merge rules

The rules are pure functions in `packages/core/src/sync/`. Both apps use the same code. No rule uses a clock to select a winner.

**Messages of a lesson.** The functions compare the two lists of message ids and contents from the start. They first take out compaction markers and the invert switch.

1. One list is the start of the other: the longer list wins.
2. The lists are different after a shared start: both versions stay (see "Conflicts").
3. Compaction markers go back after their original message. The invert switch of the desktop wins.
4. Tails that contain only machine entries are not a conflict. The union wins. A machine entry is a delivery marker or a dismissal with a fixed id. A learner message or a teacher message is never a machine entry.

The phone uses rule 1 too when it gets a result. It never replaces its lesson with a version that has fewer messages.

| Record | Rule |
| --- | --- |
| Lesson title | Compare with the base. One side changed: that side wins. Both changed, or no base: the desktop wins |
| Lesson plan (`tree`) | Goes with the message list that won |
| `turns`, `extractions` | Union by `id` and by `startedAt` |
| Side chats | Union by thread id and message id |
| `createdAt`, `updatedAt` | `createdAt` never changes. `updatedAt` is the later one, but never later than the receiver's clock. It is not in the hash |
| Model and thinking level of a lesson | Never sync. A model needs a sign-in on its own device |
| Images | By SHA-256. The desktop calculates the hash again before it keeps an image |
| Graph lines (nodes, chains, coverage, checkpoints) | A line's identity is the SHA-256 of its canonical JSON. Result: the lines of both sides, minus the lines in the removal lists of both sides. The desktop's order comes first. Then `simplifyChains` runs. The phone takes the result and adds lines that it made in the meantime |
| Graph positions | Calculated on the desktop. The phone copies them |
| Imported notes | Union by source id. The file path never leaves its device |
| Folders and placements | Each folder and each placement: the title rule. A missing parent or a cycle moves the folder to the top level |
| Review ledger | Union of `completed` and `review` events. One `completed` for each lesson and step. The `backfill` marker never syncs: it would stop the backfill of the other device |
| Streak, calendar, due list | Never sync. Each device calculates them from the lessons and the ledger. The calculation counts each message id one time |
| Settings | Only the fields of an allowlist (owner decision 3), with the title rule. Unknown fields are dropped |
| Background jobs | Do not sync. Their results are in the messages |
| Keys, tokens, custom provider, file access, Claude Code, prompts, onboarding, appearance | Never sync |

After the import of a lesson, the receiver writes its missing `completed` events (`recordStepCompletions`). The import does not start an extraction. Thus the learner does not pay twice for the same text.

### 3. Conflicts

A conflict occurs when both devices added different messages after the same point.

1. The desktop's version keeps the lesson id.
2. The phone's version becomes a new lesson, a **conflict copy**, with the field `conflictOf`. Its title is "<title> (from <phone name>)".
3. The id of the copy is a hash of the lesson id and the first message that only the phone has. Thus a repeated request finds the same copy. A longer phone version makes the copy longer.
4. The copy can have its own conflict. The same rule applies again. Thus the answer in step 5 gives the final id.
5. The desktop writes the copy first and the original second. A crash between them loses nothing.
6. The phone replaces its version only in one transaction with the copy, and only when the copy contains all messages of its version.
7. A copy that is fully contained in its original or in another copy of the same lesson is removed. This delete uses `preserve-graph`.
8. The copy gets the delivery marker `steer_probe_<new id>`. Without it, the apps add a false error reply.
9. The copy gets the coverage rows of the shared messages, so that extraction does not run on them again. Graph points to messages that are only in the copy get the new lesson id.
10. Steps that were complete in the shared part do not become due twice.

### 4. Deletes

- A delete writes a **delete record** first and deletes second: the id, the message ids of the deleted version, the mode (`preserve-graph` or `delete-nodes`) and no text.
- The other device deletes its lesson only when each of its messages was in the deleted version. If it has one more message, the lesson stays, and it comes back on the first device.
- The other device runs the same delete function with the same mode, because its graph can have more lines.
- A lesson that is missing with no delete record is not deleted. It is sent again. This is the case for a restored backup.
- A lesson that exists wins over its own delete record. This is the case after a crash between the two writes.
- `rewriteLedgers` writes the hashes of the lines that it removes to a removal list first. A listed line that still exists at the next start leaves the list.
- One phone can delete at most 10 lessons on the computer in 24 hours. More deletes wait for a yes on the computer. The gateway keeps this count.
- Delete records and removal lists stay. They are small, and a second phone can need them after months.

### 5. A lesson that runs during sync

- Desktop: a lesson with a running turn, a compaction, an extraction or a background job is `busy`. A write to it gets 409 with the code `lesson-busy`. The phone skips it and tries again in the next sync.
- Phone: a lesson with a running turn is not sent. The other lessons sync.
- The graph waits while an extraction runs on either device.
- An open lesson on the computer gets the current `record-changed` event. An answer to an old question gets the current 412 `submission-stale`, and the input stays.
- One current defect must be corrected first. `artifact-ui.ts` reads the lesson, waits for the request body and then writes the old messages. It can remove messages that arrived in that time.

### 6. Confirmation and interruption

- The desktop writes a temporary file, does `fsync`, renames it and reads the lesson again from the disk. The answer has the hash of what it read.
- The phone removes an outbox row only when this hash is correct **and** the row's revision did not change.
- Each lesson is complete alone. A stop after 40 of 100 lessons keeps 40. The next sync does the other 60.
- The phone writes a lesson, its base and its outbox row in one SQLite transaction.
- The staging folder for images is emptied after 24 hours. An image without a lesson is not learner-visible.

### 7. Permission

The first sync of a phone with a data folder shows the number of lessons on each side, and the learner selects "Sync". The computer then asks one time "Sync lessons with <phone>?". After that, sync is automatic. The learner can turn it off on both devices. A new data folder id asks again. Thus lessons do not go to another person's computer without a question.

## Consequences

- The desktop gets its first record of deletes and one new store function that writes a whole lesson.
- Files deleted before this feature have no delete record. A phone that still has such a lesson brings it back one time.
- Sync replaces the mirror when it is on. Without permission to sync, the mirror continues as today.
- `phone-access.cjs` has 936 lines. The sync checks go in a new file, `phone-access-sync.cjs`.
- The web app does not get the sync routes (`apps/web/mounts.json`, excluded with a reason).
- A change of a merge rule changes the protocol number. Two different rules on two devices are not safe.

## Attack on the design

**Method.** A small model of the lesson rules (messages, copies, deletes) ran on 2026-12-24. It is not app code and it is not in the repo. It used one desktop and one to three phones. It put crashes after desktop writes, lost answers, changes during a sync and a restored desktop backup in random order. All other cases are checked by reasoning against the code only. Slice S1 must write the model again as a property test.

**Result.** The first version of the rules failed. The model found these defects, and the rules above contain the corrections:

| Defect in the first version | Correction |
| --- | --- |
| A delete that compared only with the base removed newer messages after a restored backup | A delete needs all messages to be in the deleted version |
| A phone with a copy of a copy never finished its sync | The answer gives the final id of the phone's version |
| A phone that already had an older conflict copy never finished its sync | The phone extends the copy that it has |
| Two copies of one lesson could become equal | Rule 7 in "Conflicts" |

With the corrections, 60,000 random runs lost no message, repeated no lesson, and all devices were equal at the end. Without the rule "never replace with fewer messages", 27,292 of the 60,000 runs lost messages. Thus the model can find such a defect. The model does not count messages of a deleted version, or messages that only the desktop had before the restored backup.

Result words: **holds** (no loss and no repeat), **holds with a cost** (nothing is lost, but the learner sees an effect), **open** (a slice must prove it).

| # | Attack | Result |
| --- | --- | --- |
| 1 | Data-loss test: stop the app during a reply | **Holds.** The learner's message is saved before the reply. A running lesson is not sent |
| 2 | Data-loss test: stop the app during an answer submit | **Holds.** The answer and its outbox row are in one transaction |
| 3 | Data-loss test: stop the app during a sync | **Holds** (model). The next sync compares again |
| 4 | Data-loss test: cut the network at each step | **Holds** (model). See 8 to 13 for each step |
| 5 | Data-loss test: close the desktop app during sync | **Holds** (model). Each write is a temporary file and a rename |
| 6 | Data-loss test: a lesson with more than 500 messages across restarts | **Holds** for the rules. **Open** for speed: the hash time on an iPhone is not measured (S6) |
| 7 | Crash before or during the manifest | **Holds.** Nothing changed |
| 8 | Crash after the images, before the lesson | **Holds.** The images stay in the staging folder. The next sync uses or deletes them |
| 9 | Crash after the copy, before the original | **Holds** (model). The same request finds the same copy |
| 10 | Crash after the desktop write, before the answer | **Holds** (model). The repeated request changes nothing |
| 11 | Crash after the answer, before the phone writes | **Holds** (model). The outbox row stays, and the phone sends again |
| 12 | Crash between a delete record and its delete | **Holds.** The lesson that exists wins. The learner must delete it again |
| 13 | Crash between the removal list and the graph rewrite | **Holds.** A line that exists leaves the list at the next start |
| 14 | Crash between the lessons and the graph | **Holds with a cost.** The lesson is there, but its ideas come with the next sync |
| 15 | Both clocks wrong | **Holds** for lessons: no rule uses a clock. **Cost:** due dates and study days use the wrong message times. The phone shows a warning when the clocks differ by more than 5 minutes |
| 16 | The same lesson changed on both devices | **Holds with a cost** (model). Two lessons, and the shared part is in both |
| 17 | The same again, during the sync that makes the copy | **Holds** (model). The copy becomes longer. No second copy |
| 18 | Only a title changed on both devices | **Holds with a cost.** The desktop title wins. The phone title is lost |
| 19 | Delete on one side, a new message on the other | **Holds** (model). The lesson stays on both. **Cost:** with `delete-nodes`, its old ideas are gone until extraction runs again |
| 20 | Delete on one side, only a new title on the other | **Holds.** The delete wins, because no message is new |
| 21 | A second phone | **Holds** (model, three phones). The merge needs no state for each phone |
| 22 | Two phones send the same lesson at the same time | **Holds.** The desktop does one block after the other |
| 23 | A repeated request, also after days | **Holds** (model). An old version is the start of the new one, so nothing changes. If the lesson was deleted in the meantime, the desktop answers `lesson-deleted`, and the phone uses the delete rules |
| 24 | A desktop restored from an old backup | **Holds** (model) for all that a phone has. Data that was only on the desktop is lost with the backup, not with sync |
| 25 | A phone restored from an iOS backup | **Holds** by reasoning. It must pair again, and old lessons are the start of the new ones. A lesson deleted since then is deleted again |
| 26 | A second computer | **Holds with a cost.** The phone carries lessons from one computer to the other. The first-sync question (section 7) shows this |
| 27 | One side has a newer data format | **Holds.** The lesson is skipped, with the message "Update OrbiTutor" |
| 28 | The disk or the phone is full | **Holds.** The write fails before the rename or the transaction ends. The outbox row stays |
| 29 | The same idea learned on both devices before the first sync | **Holds with a cost.** The graph has two similar nodes. No rule joins them, because the auditor sees only new ideas |
| 30 | A stolen phone sends false lessons | It can add lessons and extend them. It cannot remove a message, change a setting outside the allowlist or send a key. It can delete 10 lessons in 24 hours with no question. **Accepted risk** until the learner removes the phone |
| 31 | Power loss directly after the confirmation | **Open.** The folder itself has no `fsync`. If the file is lost, the phone still has the lesson and sends it again. Data that the phone then deletes is not protected |

**Weakest points:**

- 29: two similar nodes in the graph.
- 16: the learner must clean up the copies.
- 15: wrong due dates with a wrong clock.
- 6: the speed on the iPhone is not known.
- 30: a stolen phone can add false lessons and delete a few.

## Threat model: proposed text

`.claude/claude-security-guidance.md` has 7186 bytes and must stay under 8 KB. Slice S5 adds this text (keep it this short):

```md
## Phone sync (ADR 0005)

- Entry points, desktop only: `/api/sync/{manifest,lessons,images,graph,organization,practice,settings}`. The gateway checks permission for this device, body size, id shape and rate, and sets the device id header itself (it drops one from the phone).
- A synced record is untrusted (rule 7): strict schema, image hash calculated again, no file path, no key, no unknown settings field.
- A phone can never remove a message, set a provider, base URL, file access or prompt, or delete more than 10 lessons in 24 hours without a yes on the computer.
```

| Threat | Guard |
| --- | --- |
| A changed base URL sends the desktop's custom key to another server | `customProvider` is not in the settings allowlist, and unknown fields are dropped |
| A false tool result in a lesson gives instructions to the desktop teacher | Lesson text is data (rule 7). File tools keep their own folder rules. S4 tests a lesson with a false tool result |
| A demo or figure in a synced lesson runs code | The current sandbox and its CSP (rule 8) |
| A path in an id or an image name | Only `[A-Za-z0-9_-]` for ids and 64 hex characters for images. The gateway and the server both check |
| A very large or very deep body | Size limits in the gateway, message and depth limits in the parser, one write at a time |
| One phone uses the name of another phone | The gateway sets the device id from the token |
| A file path shows the user's name | Imported notes sync without the path |
| Lessons go to another person's computer | A question on both devices before the first sync, for each data folder id |
| Learner text in a log | Logs contain ids, counts and codes only |

## Error states

Each state needs a test. No message shows server text. "Computer" is the name of the paired computer when the phone knows it.

| # | State | Message for the learner | What the app does |
| --- | --- | --- | --- |
| 1 | The computer cannot be reached | "The phone cannot reach the computer. Your changes are saved on this phone and sync later." | Tries again when the app opens or the network changes |
| 2 | The pairing was removed or expired | "This phone is not paired with the computer anymore. Pair again to sync." | Stops. Keeps all lessons and waiting changes |
| 3 | The desktop app is too old | "Update OrbiTutor on the computer to sync." | Stops |
| 4 | The phone app is too old | "Update OrbiTutor on this phone to sync." | Stops |
| 5 | The learner did not permit sync on the computer yet | "Allow the sync on the computer." | Waits |
| 6 | The learner refused or turned off sync on the computer | "Sync is off on the computer. To turn it on, open Phone Access on the computer." | Stops |
| 7 | A computer that this phone does not know | "This phone has <n> lessons, and <computer> has <m>. Sync puts all of them on both devices." | Waits for "Sync" or "Not now" |
| 8 | A lesson is busy | "<title> syncs when its reply is complete." | Skips it. Syncs the others |
| 9 | The connection stops during a sync | "The sync stopped. <n> changes still wait. Nothing is lost." | Continues in the next sync |
| 10 | Changed on both devices | "You used <title> on both devices. Both versions are saved. The one from this phone is <copy title>." | Shows both lessons |
| 11 | Deleted on one device, continued on the other | "<title> was deleted on the other device, but it has new messages here. OrbiTutor kept it." | Keeps it on both |
| 12 | More than 10 deletes in 24 hours | On the computer: "<phone> wants to delete <n> lessons on this computer." with "Delete" and "Keep" | Waits. "Keep" sends the lessons to the phone again |
| 13 | A lesson is too large | "<title> is too large to sync. It stays on this device." | Skips it |
| 14 | A lesson cannot be read or has a newer format | "OrbiTutor could not sync <title>. Update OrbiTutor on both devices, and then try again." | Skips it. Does not change it |
| 15 | The computer's disk is full or refuses the write | "The computer could not save the lessons. Free some space on it, and then try again." | Stops. Keeps the changes |
| 16 | The phone is full | "This phone has no space for the lessons. Free some space, and then try again." | Stops. Keeps what arrived |
| 17 | The confirmation hash is wrong | "The computer could not confirm <title>. The phone sends it again." | Keeps the change. After 3 times, shows state 14 |
| 18 | The clocks differ by more than 5 minutes | "The clocks of the phone and the computer are different. Practice dates can be wrong. Set both clocks to automatic." | Continues |
| 19 | The graph cannot be merged | "Your lessons are synced. The knowledge graph is not. The phone tries again later." | Keeps both graphs unchanged |
| 20 | Any other failure | "The sync did not finish. Your lessons are safe on this phone. Try again." | Keeps the changes |

## Slices

Each slice has its own branch and PR. No slice shows sync to a learner before S7. S5 needs a `security-auditor` run.

| Slice | Needs | Can run at the same time as |
| --- | --- | --- |
| S1 Merge rules | nothing | S2, S3 |
| S2 Desktop stores | nothing | S1, S3 |
| S3 Phone stores | nothing | S1, S2 |
| S4 Desktop sync service | S1, S2 | S8 |
| S5 Gateway and permission | S4 | S6, S8 |
| S6 Phone sync client | S1, S3, S4 | S5, S8 |
| S7 Phone screens | S5, S6 | S8 |
| S8 Practice, folders and delete on the phone alone | S3 | S4 to S7 |
| S9 Proof and release gate | S5 to S8 | nothing |

**S1. Merge rules.** Files: new `packages/core/src/sync/` (`hash.ts`, `lesson.ts`, `graph.ts`, `organization.ts`, `practice.ts`, `settings.ts`, `types.ts`) and an export for the phone bundle.
Acceptance: a test for each rule in section 2 and for conflict rules 1 to 10. A property test repeats the model of this ADR with fixed seeds, and it fails when the rule "never fewer messages" is removed. A merge of a result with itself changes nothing. The phone and the desktop calculate the same hash for the golden data.

**S2. Desktop stores.** Files: `packages/core/src/ports.ts`, `packages/server/src/store/{chats,graph,sync-records}.ts`, `packages/server/src/server/source-deletion.ts`, `routes/chats/[id]/artifact-ui.ts`, and the web stores that share the port.
Acceptance: each delete path writes a record first. A simulated crash between the two writes keeps the lesson. A graph rewrite lists exactly the lines that it removed. A whole-lesson write keeps `updatedAt` and unknown fields. The invert switch cannot remove a message that arrived during its request (from the code, this defect exists today). The data folder id stays the same after a restart.

**S3. Phone stores.** Files: `apps/mobile/src/store/` (schema version 2, origin `synced`, base table, folders, review ledger, outbox entities) and `apps/mobile/src/solo/local-fetch.ts` (show synced lessons).
Acceptance: version 1 data opens in version 2 with nothing lost. A crash in the migration keeps version 1. A synced lesson shows without a computer and can continue. A change after a send keeps its outbox row.

**S4. Desktop sync service.** Files: new `packages/server/src/server/sync/` and `packages/server/src/routes/sync/`, `routes.json`, the mounts of both apps. The routes are not on the gateway allowlist yet.
Acceptance: each request of section 1 with good, bad, repeated and too large bodies. `lesson-busy` for each type of running work. Stop the server after each write, start it again and repeat the request: the result is the same. No settings field outside the allowlist changes. The web app answers 404.

**S5. Gateway and permission.** Files: new `apps/desktop/electron/phone-access-sync.cjs`, `phone-access.cjs`, the Phone Access window, `.claude/claude-security-guidance.md`, `apps/mobile/docs/TRANSPORT-SECURITY.md`.
Acceptance: no sync route answers before the yes on the computer. A device id header from the phone is dropped. A removed phone gets 401 in the middle of a sync. The question shows at the 11th delete in 24 hours, also with one delete in each sync. "Keep" deletes nothing.

**S6. Phone sync client.** Files: new `apps/mobile/src/sync/`, and integration tests in `packages/mobile-desktop-parity`.
Acceptance: phone first and computer first with the golden data and the real desktop server. Cut the connection at each step of section 1. Two phone stores with one server. The time for the hash and the sync of 100 lessons on the owner's iPhone is measured and recorded.

**S7. Phone screens.** Files: `apps/mobile/src/app/` (Settings, "Where lessons run", lesson list) and `apps/mobile/src/lib/user-error.ts`.
Acceptance: "Sync now", the last sync time and the waiting count. Each error state shows its message in a test. The owner approves a mockup before the build.

**S8. Practice, folders and delete on the phone alone.** Files: `apps/mobile/src/solo/`, the delete and folder screens.
Acceptance: a solo lesson writes `completed` and `review` events. The due list works without a computer. A lesson delete has the two modes of the desktop and writes a delete record.

**S9. Proof and release gate.** Files: tests and documents only.
Acceptance: all data-loss tests of `apps/mobile/docs/PRD.md` on a real iPhone and a **copy** of a data folder, never the owner's real one. Both owner cases (phone first, computer first). The export of all lessons works. Then the owner can permit the release of the phone alone.

## Decisions for the owner

1. **You use the same lesson on the phone and on the computer before they sync. What do you want to see?** Recommendation: two lessons. The computer's version keeps its name, and the phone's version gets "(from <phone name>)". Nothing is lost, and you delete the one that you do not want.
2. **You delete a lesson on one device, but you continued it on the other. Which one wins?** Recommendation: the lesson stays. You can delete it again, but nobody can bring back a lost lesson.
3. **Which settings do you want to be the same on both devices?** Recommendation: only the knowledge graph settings and the settings for long lessons. The model choice stays separate on each device, because each device has its own sign-ins. Keys never move.
4. **Does sync start by itself?** Recommendation: ask one time on the phone and one time on the computer. After that, it is automatic when the phone app is open and the computer is reachable. You can turn it off.
5. **Does a delete on the phone also delete the lesson on the computer?** Recommendation: yes, because the two devices then always show the same lessons. The phone says it before the delete. For more than 10 lessons in one day, the computer asks you first.

## Not checked

- The speed of the hash and of a large SQLite write on an iPhone.
- That `fsync` in Node reaches the disk hardware on all three desktop systems.
- The behavior of iOS backups with the phone's database (this comes from memory).
- The graph, ledger, folder and settings rules have no model yet. S1 must test them.
- The model also has no compaction markers, no machine entries and no restored iPhone backup.
