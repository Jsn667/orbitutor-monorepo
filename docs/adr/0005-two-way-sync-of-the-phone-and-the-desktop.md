# 0005. The phone starts each sync, and the desktop merges

- Status: proposed (2026-12-24, corrected 2026-12-27 after an independent review; issue 10 and slice D of issue 12 in `apps/mobile/docs/ISSUES.md`; the owner reviews it with the PR)

## Context

The phone can teach lessons without a computer. It is not released for that use until sync works in both directions. The owner fixed these rules:

- **Phone first.** A learner has lessons on the phone, installs the desktop app later and pairs. All lessons and the knowledge graph come to the computer.
- **Computer first.** All desktop lessons and the graph come to the phone.
- No lesson is lost, and none is repeated. A permanent connection is not necessary.
- API keys and sign-in tokens never sync.

Facts in the code that shape the design:

| Fact                                                                                                                        | Where                                                                          | Effect                                                  |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------- |
| The desktop has no change log, no revision number and no record of deletes                                                  | `packages/server/src/store/chats.ts`                                           | Sync must compare states. Deletes need new desktop work |
| Messages are not only appended. Compaction inserts a marker in the middle, and the invert switch changes a message in place | `packages/server/src/server/compaction.ts`, `routes/chats/[id]/artifact-ui.ts` | These two things must stay out of the comparison        |
| Graph lines have no id of their own. Deletes and `simplifyChains` rewrite whole files                                       | `packages/core/src/graph.ts`, `graph-deletion.ts`                              | A "union by id" brings deleted lines back               |
| `getChat` gives null for a missing, a broken and a newer file                                                               | `packages/server/src/store/chats.ts`                                           | Sync needs a read that tells them apart                 |
| The phone's delete record has only an id and a time                                                                         | `apps/mobile/src/store/schema.ts` (`tombstones`)                               | The phone needs new delete data                         |
| The mirror removes and replaces lessons that are not `local` and have no waiting change                                     | `apps/mobile/src/store/mirror.ts`                                              | It must not see synced lessons                          |
| The gateway does not tell the server which phone calls                                                                      | `apps/desktop/electron/phone-access.cjs`                                       | The gateway must add the device id                      |

## Options

**A. Compare the states. The phone starts, the desktop merges (recommended).** The desktop sends a list of its records with a hash for each one. The phone sends each record that is different. The desktop merges it and answers. The phone copies the result.

**B. A log of operations on both sides (or a CRDT library).** Each change becomes an entry with an order. Each side sends the entries that the other side does not have.

**C. The newest copy wins.** Each side sends whole records, and the later `updatedAt` wins. A shared iCloud folder is a variant of this option.

|                                     | A. Compare states                                                | B. Operation log                                                    | C. Newest wins                     |
| ----------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------- |
| Quality                             | Keeps both versions of a lesson that changed on both devices     | The same, with finer merges in one lesson                           | Loses the older version            |
| A wrong clock                       | Cannot lose data                                                 | Safe with logical clocks                                            | Loses data                         |
| Old data                            | Works with no migration                                          | Needs a migration of each store                                     | Works                              |
| A missed entry or a restored backup | The next comparison finds and repairs it                         | A silent, permanent difference                                      | Can replace new data with old data |
| Effect on current code              | New sync code, delete records, and one hook in the graph rewrite | Every writer on the desktop must write the log, also future writers | Small                              |
| Maintenance                         | One set of pure merge functions                                  | The log, its format, its compaction and its replay                  | Small, but the defects stay        |

**Recommendation: option A.** The data is small (the largest measured lesson is 2.1 MB, the graph is 160 KB). Thus the main benefit of B, small messages, is worth little. B also makes each future writer a possible cause of silent data loss. Option C breaks "no lesson is lost".

## Decision

Four ideas carry the design. Each one removes a class of faults:

1. **A phone only adds.** The computer takes new lessons, messages, ideas, names and folders from a phone. A phone cannot change or remove what the computer has. The one exception is the delete of a lesson, and it has a limit.
2. **A lesson has one family id for its whole life.** Two versions of a lesson are one family. The graph and the review ledger use only the family id. Thus a conflict moves nothing there and counts nothing twice.
3. **The same rule on each device decides which version keeps the lesson id.** The rule looks only at the messages. Thus a second computer needs no special case.
4. **A random mark finds a restored backup.** Then deletes wait for the learner.

### 1. Protocol

A sync runs only while the phone app is open. It starts when the app opens, some minutes after the last one, after a turn ends, and on "Sync now". Only one sync runs at a time on the phone.

| Step | Request                                             | What occurs                                                                                                                                                                                                                                          | Limit for the body or the answer                                    |
| ---- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 1    | `GET /phone/v1/ping`                                | The answer has a new field, `sync: 1`. No field means that the desktop is too old                                                                                                                                                                    |                                                                     |
| 2    | `GET /api/sync/manifest`                            | The data folder id, the last mark of this phone, the computer's time and the format versions. For each lesson: `{family, hash, state}` with the state `ok`, `busy`, `unreadable` or `newer`. One hash each for the graph, the folders and the ledger | answer 8 MB                                                         |
| 3    | `PUT /api/sync/mark`                                | The phone gives a new random mark (section 5)                                                                                                                                                                                                        | 1 KB                                                                |
| 4    | `POST /api/sync/lessons/<family>/delete` or `/keep` | The phone sends a delete, or the answer "Keep" (section 5)                                                                                                                                                                                           | 1 MB                                                                |
| 5    | `PUT /api/sync/images/<sha256>`                     | An image that the desktop does not have goes to a staging folder                                                                                                                                                                                     | 2 MB                                                                |
| 6    | `POST /api/sync/lessons/<family>`                   | The phone sends one version. The desktop merges it and answers with the hash of the family                                                                                                                                                           | 26 MB                                                               |
| 7    | `GET /api/sync/lessons/<family>`                    | The phone gets all versions and the delete record of a family with a different hash                                                                                                                                                                  | 26 MB for one version. The query `version` gives them one at a time |
| 8    | `GET /api/sync/images/<sha256>`                     | The phone gets an image that it does not have                                                                                                                                                                                                        | 2 MB                                                                |
| 9    | `POST` and `GET /api/sync/graph`                    | Lessons go first, because the graph points to lessons                                                                                                                                                                                                | 26 MB                                                               |
| 10   | `POST` and `GET /api/sync/organization`             | Titles, folders and placements                                                                                                                                                                                                                       | 1 MB                                                                |
| 11   | `GET /api/sync/practice`                            | The ledger, only from the computer to the phone                                                                                                                                                                                                      | 26 MB                                                               |

Rules for all steps:

- `<family>` has the pattern `[A-Za-z0-9_-]{1,100}` and `<sha256>` has 64 hex characters. The gateway and the server both check.
- One phone can send 600 sync requests in a minute. All phones together can add 2 GB in 24 hours. Then the desktop answers 429, and the phone waits. The gateway handles one sync write at a time.
- A body must arrive in 120 seconds.
- Each request can be repeated. A second identical request changes nothing and gets the same answer.
- The desktop checks "is it busy?", merges and writes in one block with no `await`. Thus no turn can start between the check and the write.
- A lesson with the state `unreadable` or `newer` does not sync in either direction. The desktop never writes to its file.
- The desktop keeps only two things for sync with phones: one mark for each phone, and the count of deletes.

### 2. Lessons

The rules are pure functions in `packages/core/src/sync/`. Both apps use the same code.

**Family.** The family id is the id that the lesson got when it was made. The first version has this id as its record id. Each other version has its own record id and the field `conflictOf` with the family id.

**Comparison.** The functions compare the lists of message ids, never the contents. A message keeps its content after the save. Three things stay out of the comparison:

- Compaction markers.
- The invert switch of a figure. It does not sync.
- Machine entries at the end of a list: a failed or stopped reply with no text, the probe handoff, a plan block or a dismissal. The result of a background job is a real message.

**Merge.** Put the versions of both devices together. Then do these steps:

1. Remove each version that the delete record covers (section 4).
2. Remove each version that is the start of another version.
3. Give the record ids (section 3).

Both devices do the same steps. Thus nothing disappears only because one device has fewer messages, and the order of the syncs does not matter. When both devices have the same message id, the computer keeps its own content.

| Part of a lesson                    | Rule                                                                                                                                                                                                                                                                                         |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan (`tree`)                       | The computer never takes the field from a phone. It makes the plan again from the last good `plan_init` result in the messages, and `createTree` checks it. With no good result, the computer keeps its plan. The older plan stays in the messages                                           |
| Compaction marker                   | Goes only from the computer to the phone. The desktop removes a marker that comes from a phone. If necessary, the computer makes its own summary, and the learner pays for it                                                                                                                |
| Failed replies and side-chat errors | Both devices call `cleanStoredErrors` (PR #59) before they calculate a hash and before they save. A read of an old record is not sufficient, because the raw text stays on the disk until the next write                                                                                     |
| `turns`, `extractions`, side chats  | Union by `id`, by `startedAt`, and by thread id and message id. A side chat goes to each version that has its message                                                                                                                                                                        |
| `createdAt`, `updatedAt`            | `createdAt` never changes. `updatedAt` is the later one, but never later than the receiver's clock. It is not in the hash                                                                                                                                                                    |
| Model and thinking level            | Never sync. A model needs a sign-in on its own device                                                                                                                                                                                                                                        |
| Images                              | The desktop calculates the SHA-256 again. If an image is missing, it answers 409 `images-missing` with the list. The phone sends these images, or it repeats the lesson with the list `unavailable`. The lesson then syncs, and the picture shows "not available". The next sync tries again |
| Fields that this app does not know  | The desktop removes them from a phone's record. It keeps its own                                                                                                                                                                                                                             |

**Practice sessions** are lessons too, so the same rules apply.

After the import of a lesson, the receiver reads its practice results (section 6). The import does not start an extraction. Thus the learner does not pay twice for the same text.

**Opening a lesson never writes to it.** Today `repair` in `apps/mobile/src/solo/lesson-turns.ts` saves a failed reply when the learner only opens a lesson. S8 changes this: the failed reply shows on the screen, and the app saves nothing.

### 3. Conflicts

A conflict occurs when two devices added different messages after the same point. Both versions stay.

1. At the point where the versions differ, compare the first different message of each one. A message from a computer is before a message from a phone. Then the earlier message is first. Then the smaller message id is first.
2. The version that is first keeps the lesson id. Thus the version of the computer normally keeps its id and its name.
3. Each other version gets a record id from a hash of the family id and the first message that no earlier version has. Its title is "<title> (from phone)", or "<title> (other version)" when a computer made it. The learner can rename it.
4. The phone's lesson code marks each message that it saves with `madeOn: "phone"`. The mark never goes to a model provider. A wrong clock or a false mark can change only which version keeps the name.
5. The fixed id of the probe handoff uses the family id (`steer_probe_<family>`). Without this rule, the apps add a false error reply to a copy.
6. The desktop writes the copies first and the lesson last. When it starts, it does the merge steps for each family with more than one file. Thus a crash between the files loses nothing and repeats nothing.
7. A version can get a different record id later, for example when the learner deletes the first version. Then its finished jobs and plugin data go with it, and an open page follows it.

No delete record is necessary when a version becomes a part of a longer one. It is only the start of a list that is still there.

### 4. Deletes

- A device writes a **delete record** first and deletes second. The record has the family id, the message ids of the deleted version and the mode (`preserve-graph` or `delete-nodes`), and no text.
- A delete record covers a version only when it has each message of that version (without the machine entries at the end). If the other device has one more message, the lesson stays, and it comes back on the first device.
- The computer adds only messages that it had to its own record. Thus a phone cannot forbid a lesson in advance. The computer ignores a delete for a lesson that it does not have.
- A lesson that is missing with no delete record is not deleted. It is sent again.
- When both devices deleted the lesson, the computer keeps its own mode.
- **The limit.** All phones together can delete at most 10 lessons on the computer in 24 hours. More deletes wait for a yes on the computer. The server counts them in the delete records, so a new pairing or a restart does not reset the count.
- **Keep.** When the learner answers "Keep", the device adds a **restore marker** to the lesson. It is a small message with a new id that no delete record has. Thus the normal rule keeps the lesson on all devices. The marker does not show in the lesson and does not go to a model.
- A delete of one version with `delete-nodes` removes only the evidence from messages that no other version has. An argument with no message id stays while one version stays.
- Delete records stay. They are small, and a second phone can need them after months. Old phone delete records have no message ids, so they delete nothing.

### 5. A restored backup and a new pairing

The desktop keeps one random **mark** for each phone in the data folder. Each sync changes it:

1. The phone reads the mark in the manifest. It compares the mark with the last mark that it confirmed, and with each newer mark that got no answer.
2. If the mark is one of these, the sync continues as usual.
3. If the mark is different or missing, one of the two devices came from a backup, or this is a new pairing. The phone finds each lesson that one device has and the other device deleted. It saves this list. These lessons do not sync, and the phone asks "Keep" or "Delete". All other lessons sync.
4. Only then, the phone saves a new random mark and sends it. No other step runs before the desktop confirms it.

A counter is not sufficient. A restored counter can pass the phone's last value before the next sync. A random mark has no order, so this cannot occur. Step 3 must come before step 4. Otherwise a lost answer hides the restored backup.

Old titles and folders do not win after a restore, because their change numbers are lower (section 6).

**A new pairing** gives the phone a new device id. It resets the mark and the permission to sync. It does not reset the lessons, the delete records or the count of deletes.

### 6. Everything else

| Record                                                                | Rule                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Titles, folders and placements                                        | Each one has a **change number**. A change gives it the largest number that the device knows, plus 1. The higher number wins. With equal numbers, a change from a computer wins, then the later text in the alphabet. There is no base and no clock. The desktop refuses a number that is more than 1000 above its own                                                                                      |
| Folder deletes                                                        | A deleted folder keeps its id and its change number. The delete applies only when the folder is empty on the receiver. If it is not empty, the folder stays with a new number. Folders that only one device has always stay (union). A missing parent or a cycle moves the folder to the top level                                                                                                          |
| Graph lines (nodes, chains, coverage, checkpoints)                    | Union by the SHA-256 of the canonical JSON, the computer's order first. Provenance and coverage use the family id. Then `simplifyChains` runs. An extraction on one of the devices makes the graph wait                                                                                                                                                                                                     |
| Graph deletes                                                         | Go only from the computer to the phone. The computer lists the ids of deleted ideas and arguments, and the hashes of all other lines that it removed. A line, a link or an argument with a listed idea does not come back, also when its hash is new. **The computer never takes such a list from a phone.** The phone keeps one list for each data folder. It takes the list again after a restored backup |
| Imported notes                                                        | Union by source id. Only the file name goes to the other device, in `filePath`, with no folder. Thus both stores accept the record, and the path stays on its device. A delete goes from the computer to the phone with the id and `importedAt`. A new import of the same file has a new `importedAt` and stays                                                                                             |
| Graph positions                                                       | Calculated on the desktop. The phone copies them                                                                                                                                                                                                                                                                                                                                                            |
| Review ledger                                                         | **The phone sends no ledger lines.** The computer reads the results from the synced lessons and practice sessions, as it does after its own turns. The phone gets the ledger of the computer and adds the lines to its own. All lines use the family id of the lesson and of the practice session. For one step in one practice family, there is one review: the lowest grade at the first time             |
| Streak, calendar, due list, counts                                    | Never sync. Each device calculates them. The calculation counts each message id one time and each family one time                                                                                                                                                                                                                                                                                           |
| Settings                                                              | Do not sync (owner decision 3)                                                                                                                                                                                                                                                                                                                                                                              |
| Background jobs                                                       | Do not sync. Their results are in the messages                                                                                                                                                                                                                                                                                                                                                              |
| Keys, tokens, providers, file access, prompts, onboarding, appearance | Never sync                                                                                                                                                                                                                                                                                                                                                                                                  |

### 7. A lesson that runs during sync

- Desktop: a lesson with a running turn, a compaction, an extraction or a background job is `busy`. A write to it gets 409 `lesson-busy`. The phone skips it and tries again in the next sync.
- Phone: a lesson with a running turn is not sent. The other lessons sync.
- An open lesson on the computer gets the current `record-changed` event. An answer to an old question gets the current 412 `submission-stale`, and the input stays.
- One current defect must be corrected first. `artifact-ui.ts` reads the lesson, waits for the request body and then writes the old messages. It can remove messages that arrived in that time.

### 8. Confirmation and interruption

- The desktop writes a temporary file, does `fsync`, renames it and reads the lesson again from the disk. The answer has the hash of the family, and the hash of the sent messages as they are on the disk.
- On Windows, `writeFileAtomicSync` can write directly into the file when another program holds it. Sync does not permit this fallback. The write fails, the old file stays, and the phone tries again.
- The phone removes an outbox row only when the hash is correct **and** the row's revision did not change.
- Each lesson is complete alone. A stop after 40 of 100 lessons keeps 40. The next sync does the other 60.
- The phone writes a lesson, its delete record and its outbox row in one SQLite transaction.
- The staging folder for images has a limit of 200 MB. The phone sends the images of one lesson directly before that lesson. The desktop removes a staged image after 24 hours.

### 9. Permission and the mirror

The first sync of a phone with a data folder shows the number of lessons on each side, and the learner selects "Sync". The computer then asks one time "Sync lessons with <phone>?". After that, sync is automatic. The learner can turn it off on both devices. A new data folder id or a new pairing asks again. Thus lessons do not go to another person's computer without a question.

The mirror continues only for a computer with no permission to sync. It has two new rules:

- It never writes, shortens or removes a lesson with the origin `local` or `synced`. This is true also when the other computer has a lesson with the same id.
- The phone never sends a lesson with the origin `mirror` to a computer. Thus lessons of one person's computer do not go to another computer.

## Consequences

- The desktop gets its first record of deletes, one new read for sync and one new store function that writes a whole family.
- Files deleted before this feature have no delete record. A phone that still has such a lesson brings it back one time.
- With two computers, a deleted idea or imported note stays on the other computer until the learner deletes it there. The phone does not show it.
- A practice session that the learner deletes on the phone before a sync gives no result to the computer. The phone keeps the result.
- On a long lesson, the computer can make a second summary, which costs one model call.
- `phone-access.cjs` has 936 lines. The sync checks go in a new file, `phone-access-sync.cjs`.
- The web app does not get the sync routes (`apps/web/mounts.json`, excluded with a reason).
- A change of a merge rule or of `cleanStoredErrors` changes the protocol number. Two different rules on two devices are not safe.
- PR #59 must merge before S4 starts.

## Model

The model is in [`0005-sync-model/`](0005-sync-model/run.mjs). It is not app code. Start it with `node docs/adr/0005-sync-model/run.mjs [runs] [seconds]`.

**What it does.** Each run makes 30 to 60 random events: new messages, failed replies, practice results, deletes, new titles, backups, restores, "Keep" and "Delete" answers, and syncs. A sync can stop between two steps, and a device can change during a sync. The clocks are wrong in 20% of the messages. The runs use four worlds: one phone with two computers, one phone with one computer, two phones with two computers, and one pair with many backups and restores.

**What it checks.** After each sync: no message is lost on a device, and no restored lesson goes away without a question. After each event: no review counts twice. At the end, after six sync rounds with no new edits: all devices are equal, one more round changes nothing, and no lesson is there two times.

**The model can fail.** It also runs the first version of this ADR, and the new rules with one rule turned off:

| Rules                                                          | Runs that failed | What went wrong                                          |
| -------------------------------------------------------------- | ---------------- | -------------------------------------------------------- |
| First version of this ADR, two computers and no delete         | 1789 of 3000     | A lesson changes in each sync, without end               |
| First version of this ADR, a delete and then a restored backup | 3000 of 3000     | The restored lesson is deleted again with no question    |
| The computer's version always keeps the id                     | 1017 of 3000     | The devices do not become equal                          |
| No mark                                                        | 211 of 3000      | The restored lesson is deleted again with no question    |
| A counter in place of the random mark                          | 2 of 3000        | The same                                                 |
| The phone sends the new mark before it saves its decision      | 4 of 3000        | The same                                                 |
| A copy has its own practice results                            | 868 of 3000      | A review counts twice, or the results are different      |
| A failed reply counts as a message                             | 592 of 3000      | A lesson is there two times                              |
| The longer version wins                                        | 1731 of 3000     | A message is lost                                        |
| The mirror writes synced lessons                               | 1155 of 3000     | A message is lost                                        |
| A delete ignores newer messages                                | 1372 of 3000     | A message is lost, or a restored lesson is deleted again |
| **The rules of this ADR**                                      | **0 of 100,000** |                                                          |

These are the numbers of 2026-12-27. The seeds are fixed, so the runs can be repeated.

**What it does not cover:** the graph, folders, images, side chats, compaction markers and study counts. It also does not cover the 24 hours of the limit and a restored phone. S1 must test these rules. The backups of the model are complete. A backup program that copies files while a sync runs can mix old and new files, and the mark cannot always find this.

**One known limit.** The learner deletes the same lesson on the phone and on the computer, and no sync sends these deletes. Then the learner restores the computer. The phone's delete is only a normal unsent delete, so it deletes the restored lesson with no question. The first full run found this case in 15 of 100,000 runs. The check now accepts it, because the phone cannot know about the restore.

The model found three faults in the corrected rules before they were final:

- The base for titles never settled with two phones and two computers. The change number replaced it.
- A longer list with only failed replies at its end hid a real version. The merge now compares without them.
- A "Delete" for a waiting question removed also the newer version of the lesson. It now removes only what the phone deleted.

## Attack on the design

Result words: **holds** (no loss and no repeat), **holds with a cost** (nothing is lost, but the learner sees an effect), **open** (a slice must prove it). "(Model)" means that the model checks the case. All other results come from the code and are not tested.

| #   | Attack                                                                     | Result                                                                                                                                                                                                                                                                |
| --- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Data-loss test: stop the app during a reply or an answer submit            | **Holds.** The input is saved before the reply, in one transaction with its outbox row. A running lesson is not sent                                                                                                                                                  |
| 2   | Data-loss test: stop one of the apps or the network at each step of a sync | **Holds** (model). The next sync compares again                                                                                                                                                                                                                       |
| 3   | Data-loss test: a lesson with more than 500 messages across restarts       | **Holds** for the rules. **Open** for speed: the hash time on an iPhone is not measured (S6)                                                                                                                                                                          |
| 4   | Crash after the images, before the lesson                                  | **Holds.** The images stay in the staging folder. The next sync uses or deletes them                                                                                                                                                                                  |
| 5   | Crash between two files of one family                                      | **Holds** (model). The desktop merges the family again when it starts                                                                                                                                                                                                 |
| 6   | Crash after the desktop write, before the answer                           | **Holds** (model). The repeated request changes nothing                                                                                                                                                                                                               |
| 7   | Crash between a delete record and its delete                               | **Holds.** The lesson that exists wins over its own device's record. The learner must delete it again                                                                                                                                                                 |
| 8   | Crash between the removal list and the graph rewrite                       | **Holds.** A listed line that still exists at the next start leaves the list                                                                                                                                                                                          |
| 9   | Crash between the lessons and the graph                                    | **Holds with a cost.** The ideas come with the next sync                                                                                                                                                                                                              |
| 10  | Wrong clocks                                                               | **Holds** (model) for lessons. **Cost:** due dates and study days use the wrong message times. The phone shows a warning when the clocks differ by more than 5 minutes                                                                                                |
| 11  | The same lesson changed on two devices                                     | **Holds with a cost** (model). Two lessons, and the shared part is in both                                                                                                                                                                                            |
| 12  | The learner only opens a lesson, or a reply failed                         | **Holds** (model). A failed reply at the end makes no conflict                                                                                                                                                                                                        |
| 13  | Only a title changed on both devices                                       | **Holds with a cost** (model). One title is lost                                                                                                                                                                                                                      |
| 14  | Delete on one side, a new message on the other                             | **Holds** (model). The lesson stays on both. **Cost:** with `delete-nodes`, its old ideas are gone until extraction runs again                                                                                                                                        |
| 15  | Delete one of two versions with `delete-nodes`                             | **Holds.** The ideas from the shared messages stay                                                                                                                                                                                                                    |
| 16  | A second phone or a second computer                                        | **Holds** (model). All devices become equal. **Cost:** graph deletes do not go to the other computer                                                                                                                                                                  |
| 17  | A second computer with no permission to sync                               | **Holds** (model). The mirror does not touch synced lessons                                                                                                                                                                                                           |
| 18  | A desktop restored from an old backup                                      | **Holds** (model) for all that a phone has. The phone asks before a delete that it already sent or received removes a restored lesson. The section "Model" has one known limit. **Cost:** data that was only on the desktop after the backup is lost with the restore |
| 19  | A phone restored from an iOS backup                                        | **Holds** by reasoning. The mark is different, or the phone must pair again. Both ask the same question                                                                                                                                                               |
| 20  | A broken file or a file from a newer app                                   | **Holds.** The manifest says `unreadable` or `newer`, and nothing writes to the file                                                                                                                                                                                  |
| 21  | The disk or the phone is full                                              | **Holds.** The write fails before the rename or the transaction ends. The outbox row stays                                                                                                                                                                            |
| 22  | The same idea learned on both devices before the first sync                | **Holds with a cost.** The graph has two similar nodes. No rule joins them, because the auditor sees only new ideas                                                                                                                                                   |
| 23  | A deleted idea with a new link from the other device                       | **Holds.** The list has the id of the idea, not only the hashes of its lines                                                                                                                                                                                          |
| 24  | Power loss directly after the confirmation                                 | **Open.** The folder itself has no `fsync`. If the file is lost, the phone still has the lesson and sends it again. Data that the phone then deletes is not protected                                                                                                 |

**Weakest points:** two similar nodes (22), the copies that the learner must clean up (11), and the unknown speed on the iPhone (3). The next section describes a stolen phone.

## What a phone can do to the computer

These facts are for the owner. They apply also to a stolen, unlocked phone, until the learner removes it in Phone Access.

- **Read:** all lessons, the graph and the practice results. A paired phone can read them today. With sync, a copy also stays on the phone when the computer is off.
- **Delete:** 10 lessons in each 24 hours with no question, and the ideas that come only from these lessons. Thus 10 more can go on the next day. A backup brings them back.
- **Change:** titles and folders. A paired phone can do this today.
- **Add:** false lessons, messages, ideas and practice results. A false message can continue a real lesson, and then the plan of that lesson changes too.
- **Not possible through sync:** change one message, erase the graph, replace the summary of a lesson, change a setting, or read a key.

## Threat model: proposed text

`.claude/claude-security-guidance.md` has 7186 bytes, and 7453 bytes after PR #59. It must stay under 8 KB. S5 adds this text (keep it this short):

```md
## Phone sync (ADR 0005)

- Entry points, desktop only: `/api/sync/*`. The gateway checks permission, size, id shape and rate, and sets the device id itself.
- A phone only adds. It never changes a message, plan, summary, setting or ledger line, and it sends no removal list. Exception: 10 lesson deletes in 24 hours for all phones, then a yes on the computer.
- Both sides run `cleanStoredErrors` before a hash and a save. No key, no file path.
```

The rule "no route takes ledger events from a client" in the section "Practice ledger" stays true, because the phone sends no ledger lines. S5 also corrects the header of `apps/desktop/electron/phone-access.cjs`. It says that only the folder writes pass through checks. The new text must name the sync writes. "Keys, subscriptions, providers, prompts and settings writes stay desktop-only" stays true.

| Threat                                                                    | Guard                                                                                                            |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A part of a key travels in the error text of a provider                   | Both devices clean `errorMessage`, `diagnostics` and the side-chat `error` before the hash and the save          |
| A phone with false data erases the plan or the context of a lesson        | The computer makes the plan from the messages, and it removes compaction markers from a phone                    |
| A phone erases the graph                                                  | The computer takes no removal list and only 10 lesson deletes in 24 hours                                        |
| A phone writes false practice results for other lessons                   | No ledger lines from a phone. A result needs a practice session in a synced lesson                               |
| A false tool result in a lesson gives instructions to the desktop teacher | Lesson text is data (rule 7). File tools keep their own folder rules. S4 tests a lesson with a false tool result |
| A demo or figure in a synced lesson runs code                             | The current sandbox and its CSP (rule 8)                                                                         |
| A path in an id or an image name                                          | The patterns of section 1, in the gateway and in the server                                                      |
| A very large or very deep body, or a full disk                            | The limits of section 1 and of the staging folder, message and depth limits in the parser                        |
| One phone uses the name of another phone                                  | The gateway sets the device id from the token, and drops one from the phone                                      |
| Lessons go to another person's computer                                   | A question on both devices, and no `mirror` lesson in a sync                                                     |
| Learner text in a log                                                     | Logs contain ids, counts and codes only                                                                          |

## Error states

Each state needs a test. No message shows server text. "Computer" is the name of the paired computer when the phone knows it.

| #   | State                                                     | Message for the learner                                                                                                      | What the app does                                     |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1   | The computer cannot be reached                            | "The phone cannot reach the computer. Your changes are saved on this phone and sync later."                                  | Tries again when the app opens or the network changes |
| 2   | The pairing was removed or expired                        | "This phone is not paired with the computer anymore. Pair again to sync."                                                    | Stops. Keeps all lessons and waiting changes          |
| 3   | The desktop app is too old                                | "Update OrbiTutor on the computer to sync."                                                                                  | Stops                                                 |
| 4   | The phone app is too old                                  | "Update OrbiTutor on this phone to sync."                                                                                    | Stops                                                 |
| 5   | The learner did not permit sync on the computer yet       | "Allow the sync on the computer."                                                                                            | Waits                                                 |
| 6   | No answer on the computer in 60 seconds                   | "Nobody allowed the sync on the computer. Select Sync to ask again."                                                         | Stops. Sends nothing                                  |
| 7   | The learner refused or turned off sync on the computer    | "Sync is off on the computer. To turn it on, open Phone Access on the computer."                                             | Stops                                                 |
| 8   | A computer that this phone does not know                  | "This phone has <n> lessons, and <computer> has <m>. Sync puts all of them on both devices."                                 | Waits for "Sync" or "Not now"                         |
| 9   | A restored backup, or a new pairing, with deleted lessons | "<n> lessons that you deleted are still on one of the devices. Do you want to keep them?" with the list, "Keep" and "Delete" | These lessons wait. All others sync                   |
| 10  | A lesson is busy                                          | "<title> syncs when its reply is complete."                                                                                  | Skips it. Syncs the others                            |
| 11  | The connection stops during a sync                        | "The sync stopped. <n> changes still wait. Nothing is lost."                                                                 | Continues in the next sync                            |
| 12  | Changed on both devices                                   | "You used <title> on both devices. Both versions are saved. The other one is <copy title>."                                  | Shows both lessons                                    |
| 13  | Deleted on one device, continued on the other             | "<title> was deleted on the other device, but it has new messages here. OrbiTutor kept it."                                  | Keeps it on both                                      |
| 14  | More than 10 deletes in 24 hours, on the computer         | "<phone> wants to delete <n> lessons on this computer." with "Delete" and "Keep"                                             | Waits. "Keep" sends the lessons to the phone again    |
| 15  | The same, on the phone                                    | "<n> deleted lessons are still on the computer. Confirm the delete on the computer."                                         | Waits. Syncs the other lessons                        |
| 16  | A lesson is too large                                     | "<title> is too large to sync. It stays on this device."                                                                     | Skips it                                              |
| 17  | A lesson cannot be read                                   | "OrbiTutor cannot read <title> on <device>. It did not change the file."                                                     | Skips it. Does not change it                          |
| 18  | A lesson has a newer format                               | "Update OrbiTutor on both devices to sync <title>."                                                                          | Skips it. Does not change it                          |
| 19  | An image is missing on both devices                       | "A picture in <title> is not available." in the place of the picture                                                         | Syncs the lesson. Tries again later                   |
| 20  | The computer's disk is full or refuses the write          | "The computer could not save the lessons. Free some space on it, and then try again."                                        | Stops. Keeps the changes                              |
| 21  | The phone is full                                         | "This phone has no space for the lessons. Free some space, and then try again."                                              | Stops. Keeps what arrived                             |
| 22  | The confirmation hash is wrong 3 times                    | "The computer could not confirm <title>. It stays on this phone, and the phone tries again later."                           | Keeps the change                                      |
| 23  | Too many requests or too much data                        | "The computer has received too much data for now. The sync continues later."                                                 | Waits. Keeps the changes                              |
| 24  | The clocks differ by more than 5 minutes                  | "The clocks of the phone and the computer are different. Practice dates can be wrong. Set both clocks to automatic."         | Continues                                             |
| 25  | The graph cannot be merged                                | "Your lessons are synced. The knowledge graph is not. The phone tries again later."                                          | Keeps both graphs unchanged                           |
| 26  | Any other failure                                         | "The sync did not finish. Your lessons are safe on this phone. Try again."                                                   | Keeps the changes                                     |

## Slices

Each slice has its own branch and PR. No slice shows sync to a learner before S7. S5 needs a `security-auditor` run.

| Slice                                              | Needs          | Can run at the same time as |
| -------------------------------------------------- | -------------- | --------------------------- |
| S1 Merge rules                                     | nothing        | S2, S3                      |
| S2 Desktop stores                                  | nothing        | S1, S3                      |
| S3 Phone stores                                    | nothing        | S1, S2                      |
| S4 Desktop sync service                            | S1, S2, PR #59 | S8                          |
| S5 Gateway and permission                          | S4             | S6, S8                      |
| S6 Phone sync client                               | S1, S3, S4     | S5, S8                      |
| S7 Phone screens                                   | S5, S6         | S8                          |
| S8 Practice, folders and delete on the phone alone | S1, S3         | S4 to S7                    |
| S9 Proof and release gate                          | S5 to S8       | nothing                     |

**S1. Merge rules.** Files: new `packages/core/src/sync/` (`hash.ts`, `lesson.ts`, `deletes.ts`, `graph.ts`, `organization.ts`, `practice.ts`, `types.ts`), `packages/core/src/study-summary.ts`, `practice-due.ts`, `graph-deletion.ts`, and an export for the phone bundle.
Acceptance: a test for each rule in sections 2 to 6. A property test does the runs of the model with the real functions, and each fault in the model's list makes it fail. It also covers what the model does not cover. The merge gives the same result in each order. The study summary counts a message in two versions one time, and a family as one lesson. The due list shows a step of two versions one time. The phone and the desktop calculate the same hash for the golden data.

**S2. Desktop stores.** Files: `packages/core/src/ports.ts`, `packages/server/src/store/{chats,graph,jobs,source-organization,sync-records}.ts`, `packages/server/src/server/{source-deletion,practice,practice-start,turn-service,study}.ts`, `packages/server/src/agent/subagents/extraction.ts`, `routes/chats/[id]/artifact-ui.ts`, and the web stores that share the port.
Acceptance: the read for sync gives `missing`, `unreadable`, `newer` or the record. Each delete path writes a record first. A simulated crash between the two writes keeps the lesson. A graph rewrite lists exactly what it removed. The ledger, the graph and the coverage use the family id. `recordStepCompletions` and `recordPracticeReviews` write nothing new for a copy. A write of a family keeps `updatedAt` and unknown fields. The invert switch cannot remove a message that arrived during its request (from the code, this defect exists today). The data folder id stays the same after a restart.

**S3. Phone stores.** Files: `apps/mobile/src/store/` (schema version 2), `mirror.ts` and `apps/mobile/src/solo/local-fetch.ts` (show synced lessons). Version 2 adds the origin `synced`, marks, waiting questions, folders, the review ledger, change numbers and outbox entities. It also adds the message ids and the mode to the delete records.
Acceptance: version 1 data opens in version 2 with nothing lost. A crash in the migration keeps version 1. A synced lesson shows without a computer and can continue. A change after a send keeps its outbox row. The mirror of a second computer changes no `synced` lesson, also with the same id and with an empty list.

**S4. Desktop sync service.** Files: new `packages/server/src/server/sync/` and `packages/server/src/routes/sync/`, `routes.json`, the mounts of both apps. The routes are not on the gateway allowlist yet.
Acceptance: each request of section 1 with good, bad, repeated and too large bodies. `lesson-busy` for each type of running work. Stop the server after each write, start it again and repeat the request: the result is the same. A false compaction marker, a missing plan, a ledger line, a removal list and an unknown field change nothing on the computer. An old record with a raw provider error leaves the computer and the phone only with the fixed text. A missing image gets the list. The web app answers 404.

**S5. Gateway and permission.** Files: new `apps/desktop/electron/phone-access-sync.cjs`, `phone-access.cjs` (also its header), the Phone Access window, `.claude/claude-security-guidance.md`, `apps/mobile/docs/TRANSPORT-SECURITY.md`.
Acceptance: no sync route answers before the yes on the computer. Each limit of section 1 has a test. A device id header from the phone is dropped. A removed phone gets 401 in the middle of a sync. The question shows at the 11th delete in 24 hours, also with one delete in each sync and after a new pairing. "Keep" deletes nothing.

**S6. Phone sync client.** Files: new `apps/mobile/src/sync/`, and integration tests in `packages/mobile-desktop-parity`.
Acceptance: phone first and computer first with the golden data and the real desktop server. Cut the connection at each step of section 1. Two phone stores with one server, and one phone store with two servers. A restored data folder asks before a delete. The time for the hash and the sync of 100 lessons on the owner's iPhone is measured and recorded.

**S7. Phone screens.** Files: `apps/mobile/src/app/` (Settings, "Where lessons run", lesson list) and `apps/mobile/src/lib/user-error.ts`.
Acceptance: "Sync now", the last sync time and the waiting count. Each error state shows its message in a test. S6 can end before S5, so S7 tests the permission, the limits and a removed phone through the real gateway. The owner approves a mockup before the build.

**S8. Practice, folders and delete on the phone alone.** Files: `apps/mobile/src/solo/` (also `lesson-turns.ts`), the delete and folder screens.
Acceptance: a solo lesson writes `completed` and `review` events. The due list works without a computer. A lesson delete has the two modes of the desktop and writes a delete record with the message ids. Opening a lesson with an unanswered message writes nothing. New messages have `madeOn: "phone"`, and a request to a provider does not have it.

**S9. Proof and release gate.** Files: tests and documents only.
Acceptance: all data-loss tests of `apps/mobile/docs/PRD.md` on a real iPhone and a **copy** of a data folder, never the owner's real one. Both owner cases (phone first, computer first). A restored desktop backup and a restored iPhone backup. The export of all lessons works. Then the owner can permit the release of the phone alone.

## Decisions for the owner

1. **You use the same lesson on the phone and on the computer before they sync. What do you want to see?** Recommendation: two lessons. Consequence: nothing is lost, but you delete the version that you do not want. The computer's version keeps its name, and the other one gets "(from phone)".
2. **You delete a lesson on one device, but you continued it on the other. Which one wins?** Recommendation: the lesson stays. Consequence: you must delete it again if you do not want it.
3. **Do you want the same settings on both devices?** Recommendation: no, settings do not sync. Consequence: you change a setting on each device, and a stolen phone cannot change the settings of your computer.
4. **Does sync start by itself?** Recommendation: ask one time on the phone and one time on the computer, and then sync automatically. Consequence: all lessons and the graph are also on the phone. You can turn it off.
5. **Can the phone delete lessons on the computer?** Recommendation: yes, at most 10 in 24 hours, and then the computer asks you. Consequence: both devices show the same lessons, but a stolen, unlocked phone can delete 10 lessons in each 24 hours until you remove it.

## Not checked

- The speed of the hash and of a large SQLite write on an iPhone.
- That `fsync` in Node reaches the disk hardware on all three desktop systems.
- The behavior of iOS backups with the phone's database and Keychain (this comes from memory).
- The numbers in the limits of section 1. They come from the largest measured lesson and the current gateway limit, not from a load test.
