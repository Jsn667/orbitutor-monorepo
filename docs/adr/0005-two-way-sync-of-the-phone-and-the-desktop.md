# 0005. The phone starts each sync, and the desktop merges

- Status: accepted (2026-12-27, owner: the five decisions at the end of this document; corrected in S1 after its security audit and its review, PR #63; issue 10 and slice D of issue 12 in `apps/mobile/docs/ISSUES.md`)

## Context

The phone can teach lessons without a computer. It is not released for that use until sync works in both directions. The owner fixed these rules:

- **Phone first.** A learner has lessons on the phone, installs the desktop app later and pairs. All lessons and the knowledge graph come to the computer.
- **Computer first.** All desktop lessons and the graph come to the phone.
- No lesson is lost, and none is repeated. A permanent connection is not necessary.
- API keys and sign-in tokens never sync.

Facts in the code that shape the design:

| Fact                                                                                                                               | Where                                                                                | Effect                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| The desktop has no change log, no revision number and no record of deletes                                                         | `packages/server/src/store/chats.ts`                                                 | Sync must compare states. Deletes need new desktop work |
| Messages are not only appended. Compaction inserts a marker in the middle, and the invert switch changes a message in place        | `packages/server/src/server/compaction.ts`, `routes/chats/[id]/artifact-ui.ts`       | These two things must stay out of the comparison        |
| Graph lines have no id of their own. Deletes and `simplifyChains` rewrite whole files                                              | `packages/core/src/graph.ts`, `graph-deletion.ts`                                    | A "union by id" brings deleted lines back               |
| A short argument makes `simplifyChains` remove longer ones, also when it is new                                                    | `packages/core/src/graph.ts`                                                         | A line from another device must not erase a line        |
| A stored message with the role `system` replaces the fresh prompt. An unknown `customType` goes to the model and not to the screen | `packages/server/src/server/pi/ui-stream.ts`, `packages/core/src/native-messages.ts` | Received messages need a strict parser                  |
| `getChat` gives null for a missing, a broken and a newer file                                                                      | `packages/server/src/store/chats.ts`                                                 | Sync needs a read that tells them apart                 |
| The phone's delete record has only an id and a time                                                                                | `apps/mobile/src/store/schema.ts` (`tombstones`)                                     | The phone needs new delete data                         |
| The mirror removes and replaces lessons that are not `local` and have no waiting change                                            | `apps/mobile/src/store/mirror.ts`                                                    | It must not see synced lessons                          |
| The gateway does not tell the server which phone calls                                                                             | `apps/desktop/electron/phone-access.cjs`                                             | The gateway must add the device id                      |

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

1. **A sync erases nothing and replaces no text.** It can add lessons, messages and ideas. It can change names and folders. It can hide a lesson in the **Trash**, and the learner can restore it.
2. **A lesson has one family id for its whole life.** Two versions of a lesson are one family. The graph and the review ledger use only the family id. Thus a conflict moves nothing there and counts nothing twice.
3. **The same rule on each device sorts the versions.** The rule looks only at the messages and the delete records. Thus a second computer, a restored backup and a new pairing need no special case.
4. **Received data is not trusted.** One strict parser checks it on both devices, also when the other device is paired. For a message that a device already has, it keeps its own text.

The Trash replaces the random mark, the question after a restored backup, the limit of 10 deletes and the restore marker of an earlier draft. Each of them protected data that a sync could erase.

### 1. Protocol

A sync runs only while the phone app is open. It starts when the app opens, some minutes after the last one, after a turn ends, and on "Sync now". Only one sync runs at a time on the phone.

| Step | Request                                 | What occurs                                                                                                                                                                                                                       | Limit for the body or the answer                                                      |
| ---- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1    | `GET /phone/v1/ping`                    | The answer has a new field, `sync: 1`. No field means that the desktop is too old                                                                                                                                                 |                                                                                       |
| 2    | `GET /api/sync/manifest`                | The data folder id, the computer's time and the format versions. For each family: `{family, hash, nameHash, state}` with the state `ok`, `busy`, `unreadable` or `newer`. One hash each for the graph, the folders and the ledger | 1000 families for one page. The query `after` has a family id and gives the next page |
| 3    | `PUT /api/sync/images/<sha256>`         | An image that the desktop does not have goes to a staging folder                                                                                                                                                                  | 2 MB                                                                                  |
| 4    | `POST /api/sync/lessons/<family>`       | The phone sends its delete records and one version, or only the records. The desktop merges and answers with the hash of the family                                                                                               | 26 MB                                                                                 |
| 5    | `GET /api/sync/lessons/<family>`        | The phone gets the versions and the delete records of a family with a different hash. The Trash does not travel                                                                                                                   | 26 MB for one version. The query `version` gives them one at a time                   |
| 6    | `GET /api/sync/images/<sha256>`         | The phone gets an image that it does not have. The query `family` names the lesson                                                                                                                                                | 2 MB                                                                                  |
| 7    | `POST` and `GET /api/sync/graph`        | Lessons go first, because the graph points to lessons                                                                                                                                                                             | 26 MB                                                                                 |
| 8    | `POST` and `GET /api/sync/organization` | Folders, and the folders of notes                                                                                                                                                                                                 | 26 MB                                                                                 |
| 9    | `GET /api/sync/practice`                | The ledger, only from the computer to the phone                                                                                                                                                                                   | 26 MB                                                                                 |

Rules for all steps:

- Each request can be repeated. A second identical request changes nothing and gets the same answer.
- The desktop checks "is it busy?", merges and writes in one block with no `await`. Thus no turn can start between the check and the write.
- A lesson with the state `unreadable` or `newer` does not sync in either direction. The desktop never writes to its file.
- The family hash has the message ids of the versions and the delete records, each one with its id, its message ids, its mode and `cancelled`. It also has the thread ids and message ids of the side chats, and the keys of `turns` and `extractions`. All of them are sorted sets without doubles, so the order on a device does not matter. The name and the folder have a hash of their own, because they can stay different while a clock is wrong. This is not an error.
- There is no request to empty a Trash, to restore a lesson from it, or to permit something. Only the learner does this, on the screen of each device.

### 2. Lessons

The rules are pure functions in `packages/core/src/sync/`. Both apps use the same code.

**Family.** The family id is the id that the lesson got when it was made. The first version has this id as its record id. Each other version has its own record id and the field `conflictOf` with the family id.

**Comparison.** The functions compare the lists of message ids, never the contents. Three things stay out of the comparison:

- Compaction markers.
- The invert switch of a figure. It does not sync.
- Machine entries at the end of a list: a failed or stopped reply with no text, the probe handoff, a plan block or a dismissal. The result of a background job is a real message.

**Merge.** Put the versions of both devices together. Then do these steps:

1. Give each received message that this device already has the content of this device.
2. Remove each version that a delete record covers (section 4). A version that this device had goes to its Trash.
3. Remove each version that is the start of another version.
4. Sort the versions and give the record ids (section 3).

Both devices do the same steps. Thus nothing disappears only because one device has fewer messages, and the order of the syncs does not matter.

**One message id has one content in a family.** The device keeps the content that it had first, in a lesson or in the Trash. This is true on the phone and on the computer. Thus a false text for a known id changes nothing. If the false text arrives first, the device keeps it. When the texts are different, the lesson thus shows a note at the message: "The other device has other text here", with the other text. It is also safe to remove a version that is the start of a longer one, because the longer one has the same text. The confirmation tells the phone which messages the computer had already, and the content hash is only for the others.

**The other text.** A device keeps at most one other text for each message and each device that sent one. Thus a false text does not take the place of the true text that comes later from another device. The device that sent a record is its **carrier**. The carrier does not travel, and no hash has it.

**Signatures of a provider do not travel.** The hidden data of a reply (`thinkingSignature`, `textSignature`, `thoughtSignature` and redacted `thinking` blocks) is only for its provider. The sender removes it, and the receiver removes it again. No hash has it, so its absence makes no other text. A device keeps the signatures of its own messages. A received reply has the local mark `received: true`, and `toLlmMessages` gives it another model name. pi-ai then sends only its text and its tool calls, as for each other model. Thus the lesson continues, also when a provider refuses a reply without its signature.

| Part of a lesson                    | Rule                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name and folder                     | They belong to a version, not to a record id (section 6)                                                                                                                                                                                                                                                                |
| Plan (`tree`)                       | The computer never takes the field from a phone. It makes the plan again from the last good `plan_init` result in the messages. The check has the same rules as `createTree`, but its time grows only with the size of the plan. With no good result, the computer keeps its plan. The older plan stays in the messages |
| Compaction marker                   | Never syncs. Each device keeps its own markers at their place and makes its own summary when it needs one. Thus no device can replace the summary of the other one, but the learner can pay for two summaries                                                                                                           |
| Failed replies and side-chat errors | Each device calls `cleanStoredErrors` (PR #59) before each hash, each save and each send, also on received data. A read of an old record is not sufficient, because the raw text stays on the disk until the next write                                                                                                 |
| `turns`, `extractions`, side chats  | Union by `id`, by `startedAt`, and by thread id and message id. A side chat or a usage line goes to each version that has its message. When no lesson has the message, it goes to the first lesson                                                                                                                      |
| `createdAt`, `updatedAt`            | `createdAt` never changes. `updatedAt` is the later one, but never later than the receiver's clock. It is not in the hash                                                                                                                                                                                               |
| Model and thinking level            | Never sync. A model needs a sign-in on its own device                                                                                                                                                                                                                                                                   |
| Pictures in the Trash               | They stay while a lesson or the Trash uses them. Today `removeImageFiles` on the phone removes them with the lesson                                                                                                                                                                                                     |
| Images                              | The desktop calculates the SHA-256 again. If an image is missing, it answers 409 `images-missing` with the list. The phone sends these images, or it repeats the lesson with the list `unavailable`. The lesson then syncs, and the picture shows "not available". The next sync tries again                            |
| Fields that this app does not know  | The parser refuses them in a message. In the lesson record, the receiver removes them and keeps its own                                                                                                                                                                                                                 |

**Practice sessions** are lessons too, so the same rules apply.

**An import starts nothing:** no turn, tool, job, extraction, plugin or network request. After the import, the receiver only reads the practice results (section 6). Thus the learner does not pay twice for the same text. If a later extraction must read more than 200,000 characters of imported text, the app first asks the learner.

**Opening a lesson never writes to it.** Today `repair` in `apps/mobile/src/solo/lesson-turns.ts` saves a failed reply when the learner only opens a lesson. S8 changes this: the failed reply shows on the screen, and the app saves nothing.

### 3. Conflicts and ids

A conflict occurs when two devices added different messages after the same point. Both versions stay.

1. At the point where the versions differ, compare the first different message of each one. A message from a computer is before a message from a phone. Then the earlier message is first. A message with no time has the time 0. Then the smaller message id is first.
2. The version that is first keeps the lesson id. Thus the version of the computer normally keeps its id.
3. Each other version gets the record id `fork_` plus 32 hex characters. They come from a hash of the family id, a separator that no id can have, and the first message that no earlier version has. Each device calculates this id itself and never takes it from the other one.
4. When two versions of a family have the same name, the lists show "(from phone)" or "(other version)" after the name of the later one. The apps do not save this text. The learner can rename it.
5. The phone's lesson code marks each message that it saves with `madeOn: "phone"`. A wrong clock or a false mark can change only which version keeps the id.
6. The fixed id of the probe handoff uses the family id (`steer_probe_<family>`). Without this rule, the apps add a false error reply to a copy.
7. A version can get a different record id later, for example when the learner deletes the first version. Its name and folder are a part of it. Its finished jobs and plugin data go with it, and an open page follows it.

**Safe writes on the desktop.** Each family has one more file, `<dataDir>/sync/families/<family>.jsonl`. It holds the delete records and the Trash (its form is in the decisions of S2). If this file is broken, the app starts normally, the lessons work, and this family does not sync (state `unreadable`). When a write changes more than one lesson file, it first puts all versions into this file. Then it writes the lesson files, and then it clears the versions. When the desktop starts, it does the merge again for each family with versions in this file. Thus a crash between two files loses nothing.

**Safe ids.** macOS and Windows normally see `CHAT_ABC.json` and `chat_abc.json` as one file. Thus an id from the other device needs these checks:

- A new family has the form that the apps make: `chat_`, then 6 to 12 of `[0-9a-z]`, then `_` and 8 hex characters in lowercase. The apps always made this form.
- An older id with another form still works, if the receiver already has a lesson with exactly this id, also in the Trash. A lesson with an unknown other form does not sync, and the learner sees error state 16.
- `fork_` is only for copies. A new family can never have it. Thus nobody can make a copy id in advance.
- Before a write, the desktop compares the id in lowercase with all lesson files and all files in `sync/families/`. It also reads the id inside the file. If the id is not equal, it does not write.
- The other forms are: message ids `[A-Za-z0-9_-]{1,128}`, folders `folder_<UUID>`, notes `src_<12 hex>`, ideas `n_<12 hex>`, arguments `arg_<12 hex>` or `arg_<64 hex>` (made by a merge) and images 64 hex characters.
- The code uses `Map` and never a plain object with a received key. Thus `__proto__` is only a text.

### 4. Deletes and the Trash

- Each delete by the learner makes a **delete record**: a random id, the family id, the message ids of the deleted version, the mode (`preserve-graph` or `delete-nodes`) and `cancelled: false`. It has no text.
- A record covers a version only when it has each message of that version (without the machine entries at the end). If the other device has one more message, the lesson stays there, and it comes back on the first device.
- **A covered version goes to the Trash, on each device.** This includes the device where the learner deletes it. There is thus only one way to delete. Today the desktop erases at once, so this changes the desktop also without sync.
- Records go in both directions. The merge is a union. Two records are the same only when the id, the message ids and the mode are the same. In a known record, only `cancelled` can change, and only from false to true. Thus a false record with the id of a true record does not stop the true one: both stay.
- **A device keeps the records of a family that it does not know**, as a family with no versions, and it gives them to the next device. Their message ids show that the lines of this lesson are real (section 6). They hide nothing and erase nothing. If the lesson arrives later, the records apply to it. The limit of these records depends on the result of the merge and not on the request: when a request has versions and also deletes all of them, the lesson is still unknown, and nothing of the versions stays. (Before the review of S1, a device refused such a record. Then the ideas of the lesson never arrived, and each sync sent the record again.)
- The limits of section 9 count the records of each carrier. A new record over the limit stays out, but a record that deletes a version with no delete yet always comes in. A record that had an effect on this device (`heldIds` or `applied`) travels directly after the learner's own records.
- A lesson that is missing with no delete record is not deleted. It is sent again.
- **Restore.** "Restore" cancels each record that covers the version. These cancelled records travel directly after the learner's own records. The normal merge then brings the lesson back on all devices. A later delete has a new record, so it works again.
- **30 days.** For a delete by the learner on this device, the days start at once. For a delete by a sync, a notice shows: "Sync moved <n> lessons to the Trash". The days start only when the learner selects "OK", and only for the versions that this notice showed. The app counts at most one day for each calendar day on which it runs. Thus a wrong clock or a long pause cannot empty the Trash.
- **Empty the Trash.** The learner can do this at once, on each device. The records stay, so the lesson does not come back.
- Delete records stay. They are small, and a second phone can need them after months. Old phone delete records have no message ids, so they delete nothing.

**Ideas of a deleted lesson.** With `delete-nodes`, both devices hide the ideas and arguments whose evidence comes only from deleted versions. This is a view, not a change of the files. It uses the rules of the current delete code (`deleteSourcesTraces`):

- **Held messages.** When a record moves a version of this device to the Trash, the device saves the message ids of this version with the record (`heldIds`). This does not travel. All other ids in a record hide nothing, because another device can write any id there.
- Evidence is hidden when an active `delete-nodes` record holds its message, no version in the lessons has it, and the next rule does not keep it.
- **Two devices can choose different modes.** The same is possible for two versions of one lesson on one device. The order for each message is: "keep" of this device, "delete" of this device, "keep" of another device, "delete" of another device. The first one that exists wins. A wrong "keep" loses nothing, but a wrong "delete" erases. The app calculates this at each read (`hiddenIds`), so the order of arrival does not matter. Two devices can thus show different ideas.
- **A request hides ideas only with a notice.** When a request hides more ideas of a version that is in the Trash already, this version gets a new notice, and its days start again after "OK". An example is a false `delete-nodes` record that also cancels the record of the learner. When no version of this device has the message any more, a notice can offer no "Restore", so these ideas stay visible. For ideas with no message id, the device saves this fact in the cancelled record (`keepsRest`). It does not travel.
- **A hidden idea stays hidden.** An idea that a delete of another device hides comes back only with a restore, a lesson with its message, or an active "keep". A cancel of another record does not bring it back.
- **Cost:** the last choice of the learner can stay on one device. Example: the computer deletes a lesson, keeps its ideas and empties its Trash. The learner then restores the lesson on the phone and deletes it again with its ideas. The phone hides the ideas, and the computer still shows them. Nothing is lost.
- Evidence with no message id can belong to an older lesson with the same family id. It is hidden only when an active `delete-nodes` record of the family holds messages, no version of the family is in the lessons, the choice rule above does not keep the ideas, and no line has evidence from another message of the family.
- An idea with other evidence stays, for example from a lesson of the phone that did not sync yet.
- The held messages stay after the Trash is empty. Thus the ideas stay hidden. The notice gives the number of hidden ideas.
- "Restore" cancels the record, so the ideas show again.
- When versions leave the Trash, the device erases only the hidden evidence from the messages of these versions. It erases evidence with no message id only when the learner made the lesson or the delete on this device. All other hidden lines stay in the files. If another device sends erased lines again, they stay hidden.
- After it erases lines, the phone gets the graph of each computer again. Without this step, a "Restore" on another device does not bring the ideas back.
- **Cost:** a device that never had the deleted lesson shows its ideas, because the learner did not delete them there.

Thus a lesson delete puts nothing on the removal list of section 6. A delete on the phone works in the same way as one on the computer. After the Trash of a device is empty, "Restore" on the other device brings back only the ideas that the other device still has.

### 5. A restored backup and a new pairing

No special rule is necessary. A restored computer has old lessons, and the phone still has the delete records. The next sync moves these lessons to the Trash of the computer, and the notice shows them. "Restore all" brings them back on all devices.

A new pairing gives the phone a new device id and asks for the permission again. The lessons, the delete records and the Trash do not depend on the device id.

### 6. Everything else

**Names and folders** have a **change number**. A change gives it the time in milliseconds, or the last number plus 1 when that is higher. The higher number wins. With equal numbers, a change from a computer wins, then the later text in the alphabet.

- A number that is more than one day in front of the receiver's clock counts as 0. Thus a false or wrong number loses to each other name, and it blocks nothing. The receiver refuses only this number, not the full request.
- **This refusal is not final.** The merge gives `early`. The phone saves the day with the settled hashes (`settledHashes`), and it tries this record again one time on each day. Thus a wrong clock starts no endless transfer, and the name arrives after the clock is correct. The same rule is for folders, for a note with a time in the future, and for the delete of a note.
- A number must be a safe integer that is not negative. Any other value also counts as 0.
- When a device finds such a number in its own data, its clock was wrong. It gives the name a new number from the current time.
- A version takes the newest name of each version that it continues.

| Record                                                                | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Folder deletes                                                        | Each folder and each place of a note keeps its carrier for the limits. A deleted folder keeps its id and its change number. The delete applies only when the folder is empty on the receiver. If it is not empty, the folder stays with a new number. Folders that only one device has always stay (union). A missing parent or a cycle moves the folder to the top level                                                                                                                                             |
| Graph lines (nodes, chains, coverage, checkpoints)                    | Union by the SHA-256 of the canonical JSON. A store saves this hash and the carrier with each line. Each device keeps its own lines first, because the first line of an idea gives its name. If a false first name arrives before the true one, the true text shows as another line of the idea. Provenance and coverage use the family id. An extraction on one of the devices makes the graph wait                                                                                                                  |
| Graph deletes                                                         | When the learner deletes one idea or one argument on the computer, its id goes on a **removal list**. A line, a link or an argument with this id does not come back. The list goes only from the computer to the phone, and it has only ids of ideas and of arguments. **The computer never takes such a list from a phone.** The phone keeps one list for each data folder and always replaces it with the new one                                                                                                   |
| Imported notes                                                        | Union by source id. Only the file name goes to the other device, in `filePath`, with no folder. Thus both stores accept the record, and the path stays on its device. A delete goes from the computer to the phone with the id and `importedAt`. A new import of the same file has a new `importedAt` and stays. A delete with a time more than one day in the future does nothing, because it would hide each later import                                                                                           |
| The Trash for ideas and notes                                         | The phone puts ideas and notes that a computer removes in its Trash, with the same notice and the same 30 days. After "Restore", they stay on this phone only                                                                                                                                                                                                                                                                                                                                                         |
| Graph positions                                                       | Calculated on the desktop. The phone copies them                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Review ledger                                                         | **The phone sends no ledger lines.** The computer reads the results from the synced lessons and practice sessions, as it does after its own turns. The phone adds the lines of the computer to its own, with the id of the computer. The computer replaces each device id with the word `phone`, so a phone never learns the id of another phone. All lines use the family id of the lesson and of the practice session. For one step in one practice family, there is one review: the lowest grade at the first time |
| Streak, calendar, due list, counts                                    | Never sync. Each device calculates them. The calculation counts each message id one time and each family one time                                                                                                                                                                                                                                                                                                                                                                                                     |
| Settings                                                              | Do not sync (owner decision 3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Background jobs                                                       | Do not sync. Their results are in the messages                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Keys, tokens, providers, file access, prompts, onboarding, appearance | Never sync                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

**Graph lines from a phone.** Today `simplifyChains` looks at all arguments together. Thus one false short argument from another device can erase a real longer one. The result also depends on the order of the lines. These rules prevent a loss:

- The computer saves the device id with each line from a phone, outside the hash. The phone marks the lines from a computer. A mark stays for ever. When a computer erased one of its lines, the phone marks the line with `sendBack` and gives it back, and the line does not become a line of the learner.
- **The merge never drops an argument because its path is long or because arguments make a circle.** Two honest paths can join into a long one. All readers of the graph are safe with a long path and with a circle, apart from `simplifyChains`. The view of the sync has its own calculation with the same rules, no deep calls and a work limit. Over the limit, it shows all arguments.
- **Two arguments with one id.** The second one gets the full SHA-256 of its premises and its conclusion as its id (`arg_` and 64 hex characters). Each device calculates the same id, and it refuses this form for another argument. Thus no false argument can take the id of a true one. The learner can delete a false argument, and the real one stays.
- **With sync, `simplifyChains` is only a view.** From the first sync of a data folder, it hides an argument and never erases it from the file. This is true on both devices. It ignores the arguments that a `delete-nodes` record hides. Thus a false short argument can hide a real one, but the real one shows again when the false one is deleted.
- The two devices can hide different arguments, because the order of their lines is different. This changes only the display, and no line is lost.
- The file does not grow without a limit. A lesson adds the same argument only one time (`assertedByChat`), a sync adds each line one time, and section 9 has a maximum. The file is larger than today by the arguments that today go away.
- A desktop with no sync keeps the present behaviour: `simplifyChains` erases redundant arguments after each extraction.
- **Provenance** must have one point or more that names a family or a note that the computer has. The family can have only delete records. A message id must be in this family, in its Trash or in its delete records. One good point is sufficient, because an old phone delete has no message ids. The answer counts the lines with no good point. It can be empty, because the apps save arguments with an empty id (`pointOf`). The current delete code also makes lines with no provenance and no `aliases`. Such a line is permitted only for an idea that the computer does not have. Thus it cannot add words to a real idea.
- **Coverage** also needs a message with `madeOn: "phone"`. Thus a phone cannot mark a computer message as "done". The cost: for a computer message that the phone extracted, and for phone lessons from before S8, the computer extracts again.
- These rules apply only to lines from a phone. The phone takes the older lines of a computer as they are.
- Each premise and each conclusion must be an idea that exists after the merge.
- **The computer skips a line that fails and merges the others.** The answer has the hash, the kind and the **reason** of each skipped line: `waiting`, `removed`, `renamed`, `shape`, `circle`, `evidence`, `full` or `future`. A line that waits also has the list of the records that it needs. The phone sends it again only when the lesson, the note or the idea that it needs changed on the computer, for example after the lesson was busy. It tries one time for each such change. A line with the reason `future` gets one try on each day. The learner sees error state 28. Only a failed calculation or a failed write leaves the complete graph unchanged.
- **No endless transfer.** After a complete graph sync, the phone saves the hash of its own lines and the graph hash of the computer. It sends the graph only when its own lines changed, when a skipped line can now pass, or when the computer does not have one of its lines any more. A graph with `cut` (section 9) does not have all lines, so there a missing line says nothing. For a line that can now pass, it sends only this line and not the full graph. It gets the graph only when the hash of the computer changed, or on another day when it refused a time in it. A skipped line alone does not start a transfer. The computer can lose an idea when it empties its Trash. It then refuses an argument for an idea that the phone did not send in that request. The phone does not count this as a try. The next sync sends the idea and the argument together.

**Practice results from a phone.** `parsePracticeSource` checks the session. The computer writes at most one line for each step of the session. It skips a result with an invalid time or a time in the future, and tries again in the next sync. Each line has the device id of the phone that sent the session. Such a line does not count while its practice session is deleted. The line of a completed step from another device has the same rule for its lesson. The phone uses the same rule for its own sessions.

### 7. A lesson that runs during sync

- Desktop: a lesson with a running turn, a compaction, an extraction or a background job is `busy`. A write to it gets 409 `lesson-busy`. The phone skips it and tries again in the next sync.
- Phone: a lesson with a running turn is not sent. The other lessons sync.
- An open lesson on the computer gets the current `record-changed` event. An answer to an old question gets the current 412 `submission-stale`, and the input stays.
- One current defect must be corrected first. `artifact-ui.ts` reads the lesson, waits for the request body and then writes the old messages. It can remove messages that arrived in that time.

### 8. Confirmation and interruption

- The desktop writes a temporary file, does `fsync`, renames it and reads the lesson again from the disk. The answer has the hash of the family, and the hash of the new messages as they are on the disk.
- On Windows, `writeFileAtomicSync` can write directly into the file when another program holds it. Sync does not permit this fallback. The write fails, the old file stays, and the phone tries again.
- The phone removes an outbox row only when the hash is correct **and** the row's revision did not change.
- Each lesson is complete alone. A stop after 40 of 100 lessons keeps 40. The next sync does the other 60.
- The phone writes a lesson, its delete records, its Trash and its outbox row in one SQLite transaction.
- The phone sends the images of one lesson directly before that lesson. The desktop removes a staged image after 24 hours.

### 9. The parser and the limits

One parser in `packages/core/src/sync/parse.ts` checks each received record on both devices, before the hash and the merge. Today a stored first message with the role `system` replaces the prompt of the teacher (`ui-stream.ts`). A `custom` message with an unknown type goes to the model and does not show on the screen (`toLlmMessages`).

- **Roles:** `user`, `assistant`, `toolResult` and `custom`. No other role.
- **Custom types:** the fixed list in `LhMarkerMessage`. An unknown type refuses the lesson.
- **Hidden text:** the model reads some text that the screen does not show. Examples are the lesson excerpts in `graph-context`, the `side-question` updates, the result of a job and the content of a `toolResult`. The parser does not refuse such a message, because older app versions made other texts. See the rule below.
- **Fields:** the exact names and types for each role and each content block. An unknown field in a message refuses the lesson.
- **Ids and times:** each id has its form, and message ids are unique in a version. A time is missing, or it is a whole number of milliseconds up to the year 9999. A time as text has only the form of `toISOString`, because each other form can contain words, or two devices can read it differently.
- **Signatures:** the parser removes them (section 2). pi-ai reads a signature as JSON and puts the result in the request, so a false one could be a system prompt. `toLlmMessages` also drops the thinking text of a received reply, because the gateway of pi (`pi-messages`) forwards it as it is. The lesson keeps this text for the learner.
- **Pictures:** a lesson that travels has no bytes of a picture, also not in a free field. The app asks its store only for ids with 64 hex characters, and only at the places where it saves pictures.
- **Names:** a name that is too long is cut and never refuses a lesson. The rename on each device has the same limit.
- **Side chats** and their `contextSnapshot` go through the same checks.

**The learner can see each received text.** For a received `custom` or `toolResult` message, the app makes the text for the model again from the details that the screen shows. If the two texts are equal, nothing more occurs. If not, or if the app cannot make it, the message shows a row "Text for the teacher" that opens the full text. The row also shows when a field of the details goes into the text for the model and the screen does not show this field. A tool call in a received `assistant` message has the same row when the screen does not show its input. A message of the learner with a citation has the row too, because the screen shows only a short part of the quote. The `contextSnapshot` of a side chat follows the same rule. The row can thus show often, for example for each `plan_init`. The owner decides in S7 whether the screen shows these texts in another way. This one rule is for each type:

| Type                                                                                  | How the app makes the text again                                                                                                                                                |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `probe-handoff`, `practice-next`, `subagent-abort`, `plan-block`, `problem-dismissed` | From the fixed text of the type. A `plan-block` never goes to the model. A `problem-dismissed` goes to it only in a summary (`serializeForSummary`), and its text must be empty |
| `practice-thinking`, `side-question`, `graph-context` with no practice                | From the details                                                                                                                                                                |
| `subagent-steer`                                                                      | From the result in the details. A demo or a figure with `notes` always shows the row, because the card does not show the notes                                                  |
| `graph-context` of a practice session                                                 | It has lesson excerpts that are not in the details, so the row shows                                                                                                            |
| `side-question-told`, `plugin-problem-submission`                                     | The app has no exact copy of the text, so the row shows                                                                                                                         |
| `toolResult`                                                                          | From the details, for the tools that make their text from them. For each other tool, the row shows                                                                              |

**No import starts a paid turn.** A version of another device never starts work by itself. A version of the learner with its last messages from another device does not start it either (the mark `waits`). New code that starts work by itself checks this first (`waitsForLearner`, or `refuseAutomaticTurn` for a turn).

A refused lesson stays on its own device, and the learner sees error state 16. The other lessons sync.

| What                            | Limit                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| One version                     | 26 MB: a lesson of 17 MB and 1,000,000 values, a plan of 512 KB, 3 MB of side chats, 2 MB of messages in all side chats, and 1 MB for each of the two kinds of usage lines. 5,000 messages, 5,000 messages in all side chats, 5,000 pictures, 1,000,000 characters in one text, 500 plan steps, 1,000 side chats, 10,000 usage lines and 10,000 extraction lines. Each list has at most 150,000 values |
| One family                      | 40 versions, 1,000 delete records, and 500,000 message ids or 24 MB in them. 5,000 other texts and 17 MB from one device. 200 MB with its Trash                                                                                                                                                                                                                                                        |
| JSON                            | 40 levels deep and 2,000,000 values. The gateway and the server check the bytes before they parse                                                                                                                                                                                                                                                                                                      |
| Graph                           | 100,000 lines, 20 premises for one argument, 1,000 other names for one idea, 5,000 points of evidence for one line, 5,000 characters in one text, 255 characters in the file name of a note. 100,000 ids and 20,000 notes in a removal list. 2,000,000 steps to calculate the view                                                                                                                     |
| Folders and places              | 10,000 folders and 20,000 folders of notes, also deleted ones. 20 levels. 26 MB. A name has at most 200 characters, and none of them needs more than 3 bytes                                                                                                                                                                                                                                           |
| Lessons that a device never had | 10,000 delete records with 1,000,000 message ids                                                                                                                                                                                                                                                                                                                                                       |
| Names                           | 200 characters                                                                                                                                                                                                                                                                                                                                                                                         |
| Requests of one phone           | 600 in a minute. One open body at a time, which arrives in 120 seconds                                                                                                                                                                                                                                                                                                                                 |
| New data from all phones        | 2 GB in 24 hours, 10 GB and 10,000 lessons in total, with the Trash. Then the computer asks the learner. It also stops below 1 GB free disk                                                                                                                                                                                                                                                            |
| Staging folder for images       | 200 MB                                                                                                                                                                                                                                                                                                                                                                                                 |

**One rule for a list that is too long** (`budget.ts`). It is the same for versions, delete records, side chats, usage lines, folders, notes, graph lines and the ledger:

- **The mark.** Each item from another device keeps the id of its carrier. It also has `relayed: true` when the carrier got the item from a third device. Only `relayed` travels, and no hash has a mark. A sync never changes a mark. An item that the learner makes or changes on this device has no mark (`asOwn`). The messages of a side chat and the pictures have marks of their own. For each version of the learner, one kept version that continues it is always a version of the learner, whatever another device sends or deletes.
- **The cost.** One number has the count, the bytes and the JSON values of an item. It never changes after the arrival, so an update cannot fill the place of another device. A rename changes the size of a folder, so there only the count is a limit, and the longest names fit in one body.
- **Send.** The items of the learner travel first. Then come the delete records that had an effect on this device, and then all others. In each of these two groups the devices share the remaining place: a small list travels complete, and large lists get equal parts. The sum is never more than one full list. The first items of a device stay, so a later item of the same device changes nothing that travels already.
- **Receive.** An update of a known item always passes. A device keeps at most two full lists that the other device made, and two that it passed on. A delete record that deletes a lesson has two more lists, but only for a lesson that was here before the request. A new item over the limit stays out. It stops no other item, and the merge gives the number (`full`, or the reason `full` for a graph line).
- **The size of a lesson.** The parser, the merge and the sender use one rule (`isLessonSize`) for the messages that they give, save or send. The parser first changes each message to the form that travels, without its folders and its view state. Thus a device saves exactly what it measured, and a second parse changes nothing. A device keeps its own text of a known message, so the merge checks the size with that text. When a lesson is too large, only this lesson stays on its device (`leftOut`), and the other versions of the family travel.
- **Nothing goes away because of a limit.** Thus the data only grows, up to the limit, and the syncs end.
- **Agreement.** The hash has only what travels. When no list is over a limit, all hashes agree. Two full devices cannot always have the same data, because each one keeps the items of its own learner. Then `full`, `leftOut`, `placesLeftOut` or the `cut` of the graph is not 0, and the learner sees it. After each complete sync, the phone saves two hashes (`SettledHashes`): the hash of the body that it **sent**, from before it merged the answer, and the hash of the body that it received. The merge of the answer can change what the phone sends. An example is a side chat from the Trash that goes into a received lesson. The next sync then sends this change. A hash from after the merge would stop it for ever. A record travels only when `mustSync` is true: the hashes are different, and one of them changed.

A hostile phone cannot use the place of another phone or of the learner. **Costs:** when many hostile devices fill the lists of an honest device, an item from a third device can stay out behind it. Also the cancel of a false delete record can have no place. Then a restored lesson stays on its device, and `leftOut` says so. The items of the learner on the two devices that sync always arrive. A false device can also continue a lesson up to the limit of 17 MB. When the learner then adds more, only this lesson stays on its device, with error state 16. The merge does not limit the bytes of all versions together: 40 versions with 26 MB each can come from one device. The store has the limit of 200 MB for one family and the limit for one day.

A device always accepts the learner's own lessons, versions and deletes on this device. The numbers of the parser and the merge are in one file (`limits.ts`). Each other number of the table comes with the slice that uses it. The desktop answers 413 or 429 for a limit. A lesson that is too large for a limit stays on its own device (error state 16).

### 10. Permission, false data and the mirror

**Permission.** The first sync of a phone with a data folder shows the number of lessons on each side, and the learner selects "Sync". The computer then asks one time "Sync lessons with <phone>?". After that, sync is automatic. The learner can turn it off on both devices.

- The gateway keeps the permission in `userData/phone-access.json`, outside the data folder. It belongs to one device id and one data folder id. Thus a new pairing or another data folder asks again.
- The gateway checks the permission before it reads a body, and again directly before it sends the request to the server.
- The gateway sets the device id from the token and drops one from the phone. The server refuses a sync request with no device id.

**The other device is not trusted.** The phone uses the same parser, limits and Trash for data from a computer.

**To remove false data.** There is no special removal rule. Phone Access shows the list "Arrived through this phone" with the name and the date of each lesson. The learner selects lessons and deletes them with the normal delete, which keeps the ideas (`preserve-graph`). They go to the Trash with normal delete records, and the learner can restore them. A button that removes everything is not safe: a learner who starts on the phone has all lessons in this list. False ideas go one at a time with the current delete of an idea.

The computer keeps the id, the name and the dates of each phone in `<dataDir>/sync/phones.json`, also after "Remove" in Phone Access. The device id says only which phone sent a lesson, not who made it.

**The mirror** continues only for a computer with no permission to sync. It has two new rules:

- It never writes, shortens or removes a lesson with the origin `local` or `synced`. This is true also when the other computer has a lesson with the same id.
- The phone never sends a lesson with the origin `mirror` to a computer. Thus lessons of one person's computer do not go to another computer.

**The provider.** `toLlmMessages` removes only the fields that it knows. S1 adds `madeOn` to this list. Without it, each request to a provider has the new field.

## Consequences

- The desktop gets its first record of deletes and its first Trash. It also gets one new read for sync and one store function that writes a whole family.
- A deleted lesson stays in the Trash of each device for 30 days or more. The learner can empty the Trash on each device.
- Files deleted before this feature have no delete record. A phone that still has such a lesson brings it back one time.
- With two computers, an idea or an imported note that the learner deletes alone stays on the other computer. The learner must delete it there too. The phone does not show it.
- A name can be lost when both devices changed it, or when a clock was wrong. No lesson depends on a clock.
- The result of a practice session from the phone does not count while the learner has this session in the Trash or deleted it.
- After the first sync, the graph file also keeps redundant arguments. They are hidden.
- The phone has no delete for one idea today. If it gets one, the idea must be deleted on the computer, or it comes back.
- On a long lesson, each device makes its own summary. The second one costs one more model call.
- `phone-access.cjs` has 936 lines. The sync checks go in a new file, `phone-access-sync.cjs`.
- The web app does not get the sync routes (`apps/web/mounts.json`, excluded with a reason).
- A change of a merge rule, of the parser or of `cleanStoredErrors` changes the protocol number. Two different rules on two devices are not safe.
- **Conditions:** PR #59 must merge before S1, S2 and S3 start. The demo frame in `packages/ui` must have the phone's CSP before S4 starts. The desktop and the web app both use this frame.

## Model

The model is in [`0005-sync-model/`](0005-sync-model/run.mjs). It is not app code. Start it with `node docs/adr/0005-sync-model/run.mjs [runs] [seconds] [first seed] [runs for a fault]`.

**What it does.** Each random run makes 30 to 60 events: new messages, failed replies, practice results, deletes, new names, backups, restored backups, notices, days, "Restore" from the Trash, and syncs. A sync can stop between two steps and between two files of a computer. Then the computer starts again with only its files. Another device can change during a sync. Some clocks are wrong by a little or by a lot, and some messages have no time. The runs use four worlds: one phone with two computers, one phone with one computer, two phones with two computers, and one pair with many backups.

A device can also be hostile: it sends false text for known ids, a delete record, or a longer false version.

**What it checks.** After each sync and each delete: each message that a device had is still in a lesson or in the Trash of the same device, with the same text. No lesson is in the Trash when the learner did not delete it. After each event: no review counts twice. At the end, after five sync rounds with no new edits:

- All devices are equal, and one more round changes nothing.
- No lesson is there two times, and no two lessons have one id.
- No version has a name that the learner gave to another version.
- A restored lesson stays, and a deleted lesson does not come back.

**Thirteen fixed sequences** test the examples of the reviews and the rare cases. Each faulty rule with a "yes" below fails its sequence each time. The rules of this ADR pass all of them.

**The model can fail.** It also runs the first version of this ADR, and the new rules with one rule changed. "Fixed" means that a fixed sequence also finds the fault each time:

| Rules                                                    | Random runs that failed | What went wrong                                       | Fixed    |
| -------------------------------------------------------- | ----------------------- | ----------------------------------------------------- | -------- |
| First version of this ADR, two computers and no delete   | 1789 of 3000            | A lesson changes in each sync, without end            |          |
| First version of this ADR, a delete and then a backup    | 3000 of 3000            | The restored lesson is deleted again with no question |          |
| The computer's version always keeps the id               | 801 of 3000             | The devices do not become equal                       |          |
| A copy has its own practice results                      | 731 of 3000             | A review counts twice                                 |          |
| A failed reply counts as a message                       | 599 of 3000             | A lesson is there two times, or comes back            |          |
| The longer version wins                                  | 1598 of 3000            | A message is lost                                     |          |
| The mirror writes synced lessons                         | 1107 of 3000            | A message is lost                                     |          |
| A delete ignores newer messages                          | 1547 of 3000            | A lesson is in the Trash with no delete               |          |
| No Trash                                                 | 2650 of 3000            | A message is lost                                     | yes      |
| The 30 days start before the notice                      | 0 of 3000               | The Trash is empty before the notice                  | yes      |
| 8aa9910f: "Keep" adds a marker message                   | 165 of 3000             | A lesson is there two times                           | yes      |
| 8aa9910f: a name belongs to a record id                  | 167 of 3000             | A version has the name of another version             | yes      |
| 8aa9910f: a number can be only a little higher           | 1996 of 3000            | The devices do not become equal                       | yes      |
| 8aa9910f: a number does not use the clock                | 0 of 3000               | A new name after a restored backup is lost            | yes      |
| 8aa9910f: no common first file for the files of a family | 33 of 3000              | A message is lost after a crash between two files     | yes      |
| 777788fd: the phone takes the content of the computer    | 918 of 3000             | The true text is lost, also from the Trash            | yes, two |
| 777788fd: a known delete record can change               | 0 of 3000               | A lesson is in the Trash with no delete               | yes      |
| A number has no maximum                                  | 0 of 3000               | A hostile number blocks each new name                 | yes      |
| **The rules of this ADR**                                | **0 of 90,000**         |                                                       | pass     |

These are the numbers of 2026-12-27. The faulty rules use the seeds 0 to 2999. The rules of this ADR use three ranges of 30,000 seeds, from 0, from 5,000,000 and from 888,000,000.

**What it does not cover:** the graph with its hidden ideas, folders, images, side chats, compaction markers, study counts, the parser, the limits and the permission. It covers the lessons of hostile devices, but not a hostile graph. It also does not cover a restored phone. S1 must test the rules, and S4 to S6 must test the other parts. In the model, one day of the clock is 50 steps and the Trash keeps a version for 3 days. The backups of the model are complete. A backup program that copies files while a sync runs can mix old and new files.

**An earlier draft (8aa9910f) had a "known limit".** The learner deleted a lesson on both devices with no sync after it, and then restored the computer. The phone deleted the restored lesson with no question. The Trash removes this limit: the lesson goes to the Trash with a notice. The random mark and its two rare faults are gone too, because no rule needs the mark.

## Attack on the design

Result words: **holds** (no loss and no repeat), **holds with a cost** (nothing is lost, but the learner sees an effect), **open** (a slice must prove it). "(Model)" means that the model checks the case. All other results come from the code and are not tested.

| #   | Attack                                                                     | Result                                                                                                                                                                                                                                                                                     |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Data-loss test: stop the app during a reply or an answer submit            | **Holds.** The input is saved before the reply, in one transaction with its outbox row. A running lesson is not sent                                                                                                                                                                       |
| 2   | Data-loss test: stop one of the apps or the network at each step of a sync | **Holds** (model). The next sync compares again                                                                                                                                                                                                                                            |
| 3   | Data-loss test: a lesson with more than 500 messages across restarts       | **Holds** for the rules. **Open** for speed: the hash time on an iPhone is not measured (S6)                                                                                                                                                                                               |
| 4   | Crash after the images, before the lesson                                  | **Holds.** The images stay in the staging folder. The next sync uses or deletes them                                                                                                                                                                                                       |
| 5   | Crash between two files of one family                                      | **Holds** (model, with only the files). The first file has all versions. S2 must test it with real files                                                                                                                                                                                   |
| 6   | Crash after the desktop write, before the answer                           | **Holds** (model). The repeated request changes nothing                                                                                                                                                                                                                                    |
| 7   | Crash between a delete record and its delete                               | **Holds.** If the lesson file is still there at the next start, the record covers it, and it goes to the Trash                                                                                                                                                                             |
| 8   | Crash between the removal list and the graph rewrite                       | **Holds.** A listed line that still exists at the next start leaves the list                                                                                                                                                                                                               |
| 9   | Crash between the lessons and the graph                                    | **Holds with a cost.** The ideas come with the next sync                                                                                                                                                                                                                                   |
| 10  | Wrong clocks                                                               | **Holds** (model) for lessons. **Cost:** a name can be lost. Names stay different on the devices while a clock is wrong by more than a day, and at most one day after that. Due dates use the wrong message times. The phone shows a warning when the clocks differ by more than 5 minutes |
| 11  | The same lesson changed on two devices                                     | **Holds with a cost** (model). Two lessons, and the shared part is in both                                                                                                                                                                                                                 |
| 12  | The learner only opens a lesson, or a reply failed                         | **Holds** (model). A failed reply at the end makes no conflict                                                                                                                                                                                                                             |
| 13  | Only a name changed on both devices                                        | **Holds with a cost** (model). One name is lost                                                                                                                                                                                                                                            |
| 14  | Delete on one side, a new message on the other                             | **Holds** (model). The lesson stays on both. Its ideas show again, because the longer version has the evidence                                                                                                                                                                             |
| 15  | Delete one of two versions with `delete-nodes`                             | **Holds.** The ideas from the shared messages stay                                                                                                                                                                                                                                         |
| 16  | A second phone or a second computer                                        | **Holds** (model). All devices become equal. **Cost:** graph deletes do not go to the other computer                                                                                                                                                                                       |
| 17  | A second computer with no permission to sync                               | **Holds** (model). The mirror does not touch synced lessons                                                                                                                                                                                                                                |
| 18  | A desktop restored from an old backup                                      | **Holds with a cost** (model). A lesson that the learner deleted after the backup goes to the Trash, with a notice. Data that was only on the desktop after the backup is lost with the restore                                                                                            |
| 19  | A phone restored from an iOS backup                                        | **Holds** by reasoning. It is the same case as 18, with the devices changed                                                                                                                                                                                                                |
| 20  | A broken file or a file from a newer app                                   | **Holds.** The manifest says `unreadable` or `newer`, and nothing writes to the file                                                                                                                                                                                                       |
| 21  | The disk or the phone is full                                              | **Holds.** The write fails before the rename or the transaction ends. The outbox row stays. The app never empties the Trash for space                                                                                                                                                      |
| 22  | The same idea learned on both devices before the first sync                | **Holds with a cost.** The graph has two similar nodes. No rule joins them, because the auditor sees only new ideas                                                                                                                                                                        |
| 23  | A deleted idea with a new link from the other device                       | **Holds.** The list has the id of the idea. For a lesson delete, the ideas are only hidden, and an idea with other evidence stays                                                                                                                                                          |
| 24  | Power loss directly after the confirmation                                 | **Open.** The folder itself has no `fsync`. If the file is lost, the phone still has the lesson and sends it again. Data that the phone then deletes is not protected                                                                                                                      |
| 25  | A hostile computer deletes everything on the phone                         | **Holds with a cost** (model for lessons). Lessons, ideas and notes go to the Trash of the phone                                                                                                                                                                                           |
| 26  | A restore on one device and a new delete on the other                      | **Holds with a cost** (model). The lesson is in the Trash again. With three devices, an old delete that did not sync yet can do the same later. The notice shows it each time, and the learner can restore it again                                                                        |
| 27  | A hostile device sends other text for known messages                       | **Holds** (model). Each device keeps its own text                                                                                                                                                                                                                                          |
| 28  | A delete record together with a longer false version                       | **Holds with a cost** (model). The true text stays, and the false message at the end shows in the lesson                                                                                                                                                                                   |

**Weakest points:** two similar nodes (22), the copies that the learner must clean up (11), and the unknown speed on the iPhone (3). The next section describes false text in a lesson.

## What a hostile device can do

These facts are for the owner. They apply to a stolen, unlocked phone until the learner removes it in Phone Access. They apply in the same way to a hostile computer that syncs with a phone.

- **Read:** all lessons, the graph and the practice results. A paired phone can read them today. With sync, a copy also stays on the phone, also in its Trash. **"Remove" in Phone Access does not erase this copy.**
- **Hide:** it can move all lessons to the Trash of the other device. They stay there for 30 days after the notice, and "Restore all" brings them back. It can also hide the ideas of these lessons, and it can bring a lesson back from this Trash.
- **Change:** names and folders. A paired phone can do this today.
- **Add:** false lessons, messages, ideas and practice results. The learner deletes false lessons in the list "Arrived through this phone", and false ideas one at a time. A false message at the end of a real lesson goes only with this lesson. A false version with an early time can take the id of the real lesson. Then the real version is the second one, with its own name.
- **Speak to the teacher:** text from one device goes to the teacher (the AI model) on the other device, as a part of the lesson. The parser stops a false prompt, also in the signature of a reply, and the learner can see each text that the teacher gets. The parser cannot see that a sentence is false.
- **Use the teacher's tools:** false text can ask the teacher of the computer to read a file. Today the file restriction is off by default (`file-access.ts`), so the teacher can read files that the learner can read. The learner must set the allowed folders to limit this. The question "Sync lessons with <phone>?" shows this advice and a button to the setting.
- **Not possible through sync:** erase a lesson or its ideas, hide the ideas of a lesson that this device does not have, change a saved message, or replace the prompt or the summary of a lesson. A false text, a false delete record or a false argument that arrives first does not stop the true one. A hostile phone cannot use up the limits of another device. The sync itself starts no tool, changes no setting and sends no key.

## Threat model: proposed text

`.claude/claude-security-guidance.md` has 7186 bytes, and 7453 bytes after PR #59. It must stay under 8 KB (8192 bytes). The new text has 1334 bytes, so the file would be too large. **Proposal:** S5 joins the three practice sections ("Practice ledger", "study summary" and "due practice") into one. They have 2755 bytes, and the new section has 1636 bytes. The file then has 7670 bytes. No rule is lost: only the reasons and the repeated sentences are gone.

The first new section replaces the three old ones:

```md
## Practice data (ADR 0003, `docs/practice/PLAN.md` section 5)

- Asset: the review ledger. Desktop: `<dataDir>/practice/reviews.jsonl` (mode 0600). Web app: table `practice_reviews` (RLS, in the account export). Only the server writes it: at the end of a turn, in the one-time backfill, and after a sync. No route takes ledger events from a client. The server reads each result from a practice transcript. With sync, a phone can send this transcript, so a hostile paired phone can add false results.
- On the phone allowlist for GET only: `/api/practice/steps?lesson=<chatId>`, `/api/practice/due` and `/api/study/summary?tz=<IANA>`. The first call can write the backfill, and no request input goes into the ledger. They return no chat text, and the summary returns no titles or ids. `steps` checks the id shape and answers 404 for another user's lesson. `tz` goes only to `Intl.DateTimeFormat`: a missing or bad name, or more than 64 characters, gives UTC. The formatter cache uses Intl's canonical names, never the request text.
- In the web app these routes use the signed-in user's stores (`withUser`).
- The phone keeps the last due list in memory only, with the token of its pairing. After a new pairing, the old list does not show.
- `POST /api/chats` with `practiceSource: {lessonChatId, stepIds, maxProblems?}` (on the allowlist) copies lesson text into a new session. Thus it needs a strict parse (id shape, 1 to 5 unique step ids of at most 200 characters, a limit from 1 to 10) and the ownership gate (`foreignChatRefusal`) on `lessonChatId`. The text goes to the model inside an escaped `<lesson-excerpt>` quote (rule 7).
```

The second new section comes after it:

```md
## Phone sync (ADR 0005)

- Entry points, desktop only: `/api/sync/*`. The gateway sets the device id and checks the permission (device id and data folder id), the decoded path, the id form, size and rate before the body. The server refuses a request with no device id.
- One strict parser on both devices (`packages/core/src/sync/`): fixed roles (never `system`), a fixed `customType` list, exact fields, sizes, ids and times. The learner can see each received text that the model reads. An import starts no turn, tool, job, extraction, plugin or request.
- A sync erases nothing and replaces no message text. It can add, rename, and hide a lesson and its ideas in the Trash, for 30 days after the learner's "OK". No route empties the Trash or gives a permission. A phone sends no removal list, plan, summary, setting or ledger line, and its graph lines never erase another line.
- Each imported lesson, line and result has the device id of its carrier.
- Synced text is data (rule 7), but it reaches the teacher, whose file tools have no folder limit by default.
- Both sides run `cleanStoredErrors` before each hash, save and send. No key, and no signature of a provider. The folder of a picture, a PDF or a note stays on its device. A path in a tool call, a tool result or a text travels, because its card and the teacher use it.
```

The old text says that `review` events never come from a client. This is true for the request body, but with sync a phone can send the transcript. The new text says so. S5 also corrects two other texts:

- The header of `apps/desktop/electron/phone-access.cjs` says that only the folder writes pass through checks. The new text must name the sync writes.
- Rule 8 says that the desktop has a strict CSP for demos. This is not true today: `demo-card.tsx` has only the sandbox. A demo can thus load data from the network. The condition of S4 corrects it for the desktop and the web app.

| Threat                                                             | Guard                                                                                                                                                       |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A signature of a reply puts a system prompt in the request         | The sender and the parser remove the signatures. A received reply goes to the provider as a reply of another model                                          |
| A part of a key travels in the error text of a provider            | Both devices call `cleanStoredErrors` before each hash, save and send                                                                                       |
| A synced message replaces the prompt or is hidden from the learner | The parser: fixed roles and types, exact fields. The row "Text for the teacher" shows each text that the screen does not have                               |
| A device with false data erases lessons                            | The Trash, with a notice and 30 days. Each device keeps its own text for a known message                                                                    |
| A phone erases the plan, the summary or the graph                  | The plan comes from the messages. No summary syncs, and a phone sends no removal list. Its arguments can hide an argument, but not erase it                 |
| A phone marks lessons as done, so that extraction skips them       | Coverage only for messages with `madeOn: "phone"`                                                                                                           |
| A phone writes false practice results                              | Not fully possible to prevent. A result does not count while its practice session is deleted                                                                |
| A false tool result in a lesson gives instructions to the teacher  | Lesson text is data (rule 7). The file restriction is off by default, so the learner must set the allowed folders. S4 tests such a lesson                   |
| A demo or figure in a synced lesson runs code                      | The sandbox, and the phone's CSP on both devices. This is a condition of S4                                                                                 |
| An id writes to the file of another lesson, or uses a special name | The id forms, the compare in lowercase, the id in the file, the prefix `fork_` and `Map` (section 3)                                                        |
| A small record that needs much calculation                         | Linear checks for the plan and the JSON, a work limit for the view, and saved hashes. S4 also puts the parse and the merge where a time limit can stop them |
| A very large or very deep body, a slow body, or a full disk        | The limits of section 9                                                                                                                                     |
| One phone uses the name of another phone                           | The gateway sets the device id from the token                                                                                                               |
| Lessons go to another person's computer                            | A question on both devices, and no `mirror` lesson in a sync                                                                                                |
| Learner text in a log                                              | Logs contain ids, counts and codes only                                                                                                                     |

## Error states

Each state needs a test. No message shows server text. "Computer" is the name of the paired computer when the phone knows it. Names from the other device show as plain text.

| #   | State                                                                   | Message for the learner                                                                                                                                                          | What the app does                                                                                                                |
| --- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The computer cannot be reached                                          | "The phone cannot reach the computer. Your changes are saved on this phone and sync later."                                                                                      | Tries again when the app opens or the network changes                                                                            |
| 2   | The pairing was removed or expired                                      | "This phone is not paired with the computer anymore. Pair again to sync."                                                                                                        | Stops. Keeps all lessons and waiting changes                                                                                     |
| 3   | The desktop app is too old                                              | "Update OrbiTutor on the computer to sync."                                                                                                                                      | Stops                                                                                                                            |
| 4   | The phone app is too old                                                | "Update OrbiTutor on this phone to sync."                                                                                                                                        | Stops                                                                                                                            |
| 5   | The learner did not permit sync on the computer yet                     | "Allow the sync on the computer."                                                                                                                                                | Waits                                                                                                                            |
| 6   | No answer on the computer in 60 seconds                                 | "Nobody allowed the sync on the computer. Select Sync to ask again."                                                                                                             | Stops. Sends nothing                                                                                                             |
| 7   | The learner refused or turned off sync on the computer                  | "Sync is off on the computer. To turn it on, open Phone Access on the computer."                                                                                                 | Stops                                                                                                                            |
| 8   | A computer that this phone does not know                                | "This phone has <n> lessons, and <computer> has <m>. Sync puts all of them on both devices."                                                                                     | Waits for "Sync" or "Not now"                                                                                                    |
| 9   | A sync moved lessons to the Trash of this device                        | "Sync moved <n> lessons to the Trash. They stay there for 30 days after you select OK." with the exact list, the number of hidden ideas, "Restore all", "Turn off sync" and "OK" | Shows it on the device with the Trash. Syncs all                                                                                 |
| 10  | A lesson is busy                                                        | "<title> syncs when its reply is complete."                                                                                                                                      | Skips it. Syncs the others                                                                                                       |
| 11  | The connection stops during a sync                                      | "The sync stopped. <n> changes still wait. Nothing is lost."                                                                                                                     | Continues in the next sync                                                                                                       |
| 12  | Changed on both devices                                                 | "You used <title> on both devices. Both versions are saved. The other one is <copy title>."                                                                                      | Shows both lessons                                                                                                               |
| 13  | Deleted on one device, continued on the other                           | "<title> was deleted on the other device, but it has new messages here. OrbiTutor kept it."                                                                                      | Keeps it on both                                                                                                                 |
| 14  | A sync moved ideas or notes to the Trash of the phone                   | "The computer removed <n> ideas and <m> notes. They stay in the Trash for 30 days." with "Restore" and "OK"                                                                      | After "Restore", they stay on this phone only                                                                                    |
| 15  | An extraction must read much imported text                              | "OrbiTutor can find the ideas in <n> imported lessons. This uses your AI provider and can cost money." with "Start" and "Not now"                                                | Waits. The lessons work without it                                                                                               |
| 16  | A lesson is too large, has an unknown id form, or the parser refuses it | "<title> cannot sync. It stays on this device."                                                                                                                                  | Skips it. Syncs the others                                                                                                       |
| 17  | A lesson cannot be read                                                 | "OrbiTutor cannot read <title> on <device>. It did not change the file."                                                                                                         | Skips it. Does not change it                                                                                                     |
| 18  | A lesson has a newer format                                             | "Update OrbiTutor on both devices to sync <title>."                                                                                                                              | Skips it. Does not change it                                                                                                     |
| 19  | An image is missing on both devices                                     | "A picture in <title> is not available." in the place of the picture                                                                                                             | Syncs the lesson. Tries again later                                                                                              |
| 20  | The computer's disk is full or refuses the write                        | "The computer could not save the lessons. Free some space on it, and then try again."                                                                                            | Stops. Keeps the changes                                                                                                         |
| 21  | The phone is full                                                       | "This phone has no space for the lessons. Free some space, and then try again."                                                                                                  | Stops. Keeps what arrived                                                                                                        |
| 22  | The confirmation hash is wrong 3 times                                  | "The computer could not confirm <title>. It stays on this phone, and the phone tries again later."                                                                               | Keeps the change                                                                                                                 |
| 23  | Too many requests or too much data                                      | "The computer has received too much data for now. The sync continues later."                                                                                                     | Waits. Keeps the changes                                                                                                         |
| 24  | The clocks differ by more than 5 minutes                                | "The clocks of the phone and the computer are different. Practice dates can be wrong. Set both clocks to automatic."                                                             | Continues                                                                                                                        |
| 25  | The graph cannot be merged                                              | "Your lessons are synced. The knowledge graph is not. The phone tries again later."                                                                                              | Keeps both graphs unchanged                                                                                                      |
| 26  | Phones added more than 10 GB or 10,000 lessons, on the computer         | "<phone> wants to add more data. Your phones have added <size> and <n> lessons." with "Allow" and "Stop"                                                                         | Waits. The phone shows state 23                                                                                                  |
| 27  | Any other failure                                                       | "The sync did not finish. Your lessons are safe on this phone. Try again."                                                                                                       | Keeps the changes                                                                                                                |
| 28  | The other device did not take some ideas or arguments                   | "<n> ideas and <m> arguments stay on this device." with a list of the lessons that they wait for                                                                                 | Syncs all others. Sends a line again only after a change of the record that it needs. A removed or a renamed line does not count |

## Slices

Each slice has its own branch and PR. No slice shows sync to a learner before S7. Each of S1 to S6, S8 and S9 gets a `security-auditor` run before its merge.

| Slice                                              | Needs                               | Can run at the same time as |
| -------------------------------------------------- | ----------------------------------- | --------------------------- |
| S1 Merge rules and parser                          | PR #59                              | S2, S3                      |
| S2 Desktop stores                                  | PR #59                              | S1, S3                      |
| S3 Phone stores                                    | PR #59                              | S1, S2                      |
| S4 Desktop sync service                            | S1, S2, the CSP of the desktop demo | S8                          |
| S5 Gateway and permission                          | S4                                  | S6, S8                      |
| S6 Phone sync client                               | S1, S3, S4                          | S5, S8                      |
| S7 Phone and desktop screens                       | S5, S6                              | S8                          |
| S8 Practice, folders and delete on the phone alone | S1, S3                              | S4 to S7                    |
| S9 Proof and release gate                          | S5 to S8                            | nothing                     |

The CSP of the desktop demo is a small PR of its own. It moves `DEMO_CSP` and the lock script to shared code, and `demo-card.tsx` in `packages/ui` uses them. Thus it covers the desktop and the web app, and it needs tests on both.

**S1. Merge rules and parser.** Files: new `packages/core/src/sync/` (the public interface is `index.ts`), `packages/core/src/native-messages.ts` (`madeOn`), `graph.ts` (`simplifyChains`), `study-summary.ts`, `practice-due.ts`, `graph-deletion.ts`, and an export for the phone bundle.
Acceptance:

- A test for each rule in sections 2 to 6. A property test does the runs of the model with the real functions, and each fault in the model's list makes it fail. It also covers what the model does not cover.
- **Parser:** it refuses the role `system`, an unknown `customType` and an unknown field. It refuses a double id, a bad time and a bad side chat. Each golden lesson passes and does not change. The golden data needs lessons from older app versions, with older job texts.
- **Content:** false text for a known id, two contents for one id in one request, and a changed delete record change nothing.
- **Text for the teacher:** for each custom type and each tool, a different text shows the row, and an equal text does not. The row also shows for hidden `thinking` blocks, a `contextSnapshot` and the `notes` of a demo or a figure.
- **False text first:** false text for a known message id arrives before the true text. The app keeps the first text and shows the difference.
- **Family hash:** a new side chat message, turn or extraction changes the hash. Another order does not change it.
- **Copies:** the `fork_` id has a separator in its hash, and an id from the other device is never used. An old id form works for a lesson in the Trash.
- **Hostile ids:** `CHAT_ABC` next to `chat_abc`, `fork_…` as a new family, `__proto__`, `constructor`, `con`, `nul`, `../x`, an encoded path and an id with 10,000 characters.
- **Graph:** a short false argument, a circle, a missing idea, false coverage for a computer message, and two paths that join into one with 550 arguments. No line goes away from the file, now or in the next extraction. A false short argument arrives and is then deleted: the real argument shows again on both devices. A line that always fails causes no endless sync. The computer skips a phone line with no provenance that adds false words to a real idea. One bad line does not stop the others. Real phone data passes: arguments with an empty message id, evidence from computer messages, and lessons with no `madeOn`.
- **Three devices:** a false text, a false delete record, a false argument and full limits from one phone arrive before the true data of another phone. The true data still works.
- **Limits:** a property test with two computers, two phones and hostile devices, very small lists, and a mix of all record kinds, marks and sizes in each request. After each step: what a device sends passes the parser and is in the limits, the items of the learner keep their mark and travel, no foreign item gets their mark, no device has more than its share, an update passes, and a device saves exactly what it measured. At the end, the transfers stop, and each difference has a reason that the app can show. Each limit fault that a review found makes the test fail when it comes back.
- **Ideas:** no request removes an idea, an argument or a note from the files, or hides an idea that the learner kept. Each other idea hides only with a notice, and it leaves the files only after the learner saw this notice or emptied the Trash. The property test checks this with false graphs, both delete modes, and a clock that moves and is wrong on one device.
- **Provider requests:** for each provider API of pi-ai, a received reply gives no `system` or `developer` item and no thinking text in the real request, and the lesson continues.
- **Work:** large plans, 10,000 arguments for one conclusion, a path of 100,000 arguments and a body with too many values end in a short time.
- **Numbers:** `2^53`, `-1`, `1.5`, `NaN` and text. The next name of the learner wins. Clocks that are one day wrong, one millisecond less and one more. Two different names do not change the family hash.
- The study summary counts a message in two versions one time, and a family as one lesson. The phone and the desktop calculate the same hash for the golden data.

**S2. Desktop stores.** Files: `packages/core/src/ports.ts`, `packages/server/src/store/{chats,graph,jobs,source-organization,sync-records}.ts`, `packages/server/src/server/{source-deletion,practice,practice-start,turn-service,study}.ts`, `packages/server/src/agent/subagents/extraction.ts`, `routes/chats/[id]/artifact-ui.ts`, and the web stores that share the port.
Acceptance:

- The read for sync gives `missing`, `unreadable`, `newer` or the record. The invert switch cannot remove a message that arrived during its request (from the code, this defect exists today).
- **Files:** a stop after each file operation of a family, with real files and a new start, loses nothing. An id that is different only in its case never changes the other file, also in `sync/families/` and on a case-sensitive disk. A broken family file or several families of 200 MB do not stop the start.
- **Deletes:** each delete path of the desktop uses the Trash, and a crash at each point keeps the lesson or the Trash. Pictures of a lesson in the Trash stay. The Trash keeps a version before the notice, also after the clock moves 10 years. The days start with "OK" and not when a hidden window makes the notice. A restore brings back the lesson, its name, its folder and the ideas that this device still has. An old id form works in the Trash.
- **Ideas:** `delete-nodes` hides only ideas with no other evidence, and it hides nothing for a version that the device never had. The ideas stay hidden after the Trash is empty, also when another device sends them again. The delete of a lesson puts nothing on the removal list. The ledger, the graph and the coverage use the family id. Each phone line keeps its device id. A write of a family keeps `updatedAt` and unknown fields.
- **The mark.** Save `carrier` and `relayed` with each item of the rule in section 9, also inside the side chats, `turns` and `extractions` of a version. Also save them with each side chat message and each picture. Call `asOwn` when the learner changes a folder or a place. `renameVersion`, `moveVersion` and `continueVersion` do this for a version. A new side chat message of the learner has no mark, and the marks of the side chat and of its other messages stay. The limit of 200 MB for one family refuses only new versions of other devices, never the ones of the learner. No code changes a saved line or record in place, because the hash and the cost belong to the object.
- **No lost mark.** `versionOfRecord` needs the saved mark of the version. `continueVersion` is the only function for new messages of the learner: it makes the version a version of the learner and settles the family.
- **Limits.** Apply the limit of 200 MB for one family before the save. The merge has no limit for the bytes of all versions: four hostile devices left 641 versions in one family in a test. Count the kept records of unknown families, and all other texts, in the limits for one day and in total.
- **The store fields.** Each graph line and each note has its mark, `hash` and, on the phone, `sendBack` (`toStoredLine`, `fromStoredLine`). A line that the learner changes gets a new hash. An other text has `carrier`. A delete record has `heldIds`, `applied` and `keepsRest`. A review line and a completed line have `device`. A family with only delete records has a family file and no lesson file.
- **A removed device.** When the learner removes a device, its delete records that moved no version of this device have no effect any more. Then a lesson that they blocked can arrive.
- **Ids and pictures.** Check each id again at the file: the exact form, the compare in lowercase, `sameFileId`, and the id in the file. `acceptsFamilyId` does not do this. Read a picture only by an id of 64 hex characters.
- **Trash.** Erase ideas only with `eraseAfterTrash` and the result of `passTrashDay` or `emptyTrash`. "OK" and "Restore all" use the exact list of the notice (`trashKey`).
- **Extraction.** Set `keepRedundantChains: true` from the first sync of the data folder. Save this fact in the data folder. Do not calculate `graphView` for each request without a cache.
- **Practice.** Lesson names, step titles and summaries go outside the `<lesson-excerpt>` quote in `newPracticeContextMessage` today. Quote and limit them, because another device can write them.

Decisions of S2 (2026-12-28):

1. **The family file** has one JSON value on each line. The first line is the head: the delete records and a short list of the Trash. Each other line is one large part. The start of the app reads only the heads. Thus a Trash of 200 MB does not stop the start. A lesson that was never deleted and never synced has no such file.
2. **A write of more than one file** first puts the new versions in the family file (`pending`). A write of only one lesson file does not, because its rename is complete or did not occur. Each read before the repair already sees the new state. The desktop does the repair at the start, before a lesson opens (`startTrash` in `apps/desktop/instrumentation.ts`), and then each hour for the families with no running work. The names in `sync/families` are on the disk before a lesson file changes or goes away. The names in `chats` are on the disk before the last write of the family file.
3. **The number and the mark of a lesson** are in the field `sync` of its file. An older app keeps this field but does not update it. Thus the number counts only while its name is the title. The mark counts only while the lesson has the same number of messages and the same last one. A name with no number has the number 0.
4. **The folders** have their numbers in the field `sync` of `source-organization.json`. The store compares this field with the visible part, so a change by an older app gets a new number. When the learner moves a lesson, its version becomes a version of the learner (`moveVersion`).
5. **The first sync** changes `graph/format.json` to version 2. From then on, each graph line has its hash, and a merge erases no redundant argument. The web database keeps version 1. From the first delete of a lesson with its ideas, a merge also erases no argument, because "Restore" can need it. This stays so after the Trash is empty, because the delete record still hides ideas. The cost is some redundant arguments in the files.
6. **The view of the graph** (`shownGraphStore`) is for each reader: the screens, the teacher tools, the auditor, practice, plugins and the phone. The code that writes the files uses all lines. The view stays in memory until a file changes. It also removes the ids of the devices.
7. **The jobs** of a version in the Trash wait with the id `trash_<hash>`. They come back with "Restore". The settings and the unknown fields of a lesson stay with their version.
8. **Erase after the Trash:** the head keeps the message ids of the erased versions (`erasing`) until the graph files are written. A stop continues at the next start, or on the next day of use.
9. **The removal list** is `sync/removed.json`. It also gets the ideas that go away when the learner deletes the source of a lesson that stays, or a note. This delete applies to all versions of the lesson, because they share one id. "Restore" does not bring these ideas back.
10. **A delete refuses** when the app cannot read a file of the lesson, or when a newer app saved it. It changes nothing, and it gives a clear message. A selection of lessons is checked completely before the first change.
11. **The limit of 200 MB** applies to each received version (`receiveFamily`). A version that only continues a known one costs its new messages. The numbers of the received data are in `sync/received.json`. They only grow: an empty Trash does not give a device more place.
12. **The web app** has a store with no Trash (`noSyncStore`). Its deletes and its database do not change. The one change for it is the text of a practice session, where all names are now in quotes.
13. A note has no saved hash. The notes are few, and their hash is fast to calculate.
14. The probe handoff has the family id, also in a copy.
15. A half-made practice session (its first write failed) is deleted at once and does not go to the Trash.
16. **A saved version is found by its messages** (`trashKey`), and never by a calculated record id. The record ids depend on the sequence of the versions, and a write can give a file to another version. After an error, the server remembers which version the learner selected. Thus a retry never deletes another one. The server forgets this when the repair completed the delete and the learner opened the lesson again. Then the next delete is for the version that the learner saw.
17. **An error after the lesson files is no error for the learner.** The lesson is in the Trash. The folders, the jobs and the last write of the family file come later, with the repair.
18. **Another program at the same time.** The store compares the stamp of each file directly before it replaces or removes the file. On a difference it reads again, at most 3 times, and then it gives the error "busy". A very small time between the check and the change stays, because the file system has no lock for all programs.
19. **A lesson that the rules cannot read** (a message with no id, two messages with one id, a list with a wrong form) never syncs. This is also so while its record is in the Trash or in a write that stopped. The learner can still delete it. Its record goes to the Trash as it is, and "Restore" brings it back unchanged. A damaged list of the folders also does not stop a delete. Then the store does not write to the list, and a restored lesson has no folder.
20. **The days of the Trash** are one number in `sync/days.json`, which grows by 1 on each day of use. Each entry in the Trash has the number at which it ends (`until`). Thus a day writes one small file, also with a large Trash. When this file is missing or damaged, the app starts at the lowest possible number: a lesson can stay longer, and never shorter. When the last counted day is more than one day after today, the clock was wrong. Then the count goes on from today, and today does not count. A difference of one day changes nothing, because the learner can travel to the west, and the same day must not count two times.
21. **The limit after the merge.** The store measures the complete family after the merge, because a merge copies a side chat into each version with its message. Over the limit, no received version comes in, and the delete records do. `sync/received.json` counts the growth of the complete family, also of a lesson of the learner.
22. **The other texts** go away with the last version that has their message. Thus no text of a lesson stays after its last version leaves the Trash.
23. **Titles and step ids in a practice** cannot give instructions. Each title is in quotes on one line. The quote mark `"` becomes `”` (U+201D), so `5"` stays inches. A backslash at the end gets a space after it. Characters that nobody sees go away, but the joiners of a script stay. A formula stays as it is. A plain step id shows as it is, and a strange one of an old lesson shows as JSON text with a maximum of 200 characters. A longer one ends with a part of its hash. The tools accept both forms.
24. **The delete dialogs** use the capability `trash`. On the desktop they name the 30 days. The web app keeps its text, because its delete is final.
25. **The speed of a large delete** depends on the disk. A delete of 100 lessons with 400 jobs needs 17 s on the Mac of the owner (Intel, macOS 26), and 16 of these seconds are 800 waits for the disk. During this time the server answers no other request. Half of the waits (400) are for the job files, because each job gets the id of the Trash. 200 are for the family files, and 200 are for the folders. The last two groups protect a lesson from a power loss. The store reads the jobs one time for the full selection. A later slice makes the delete faster: first keep the job files in their place when the lesson has no other version, then write the families in two phases.
26. **`packages/core` has no effect at its load.** Its `package.json` says `"sideEffects": false`, so a bundler removes each module that nothing uses. `core-no-effects.test.ts` fails when a module does work outside its declarations.

**An older app on the same data folder** loses no lesson. It ignores the folder `sync/`: deleted lessons do not show, and it cannot restore them. Hidden ideas show again. Its delete is final. After the first sync it refuses the graph with a message ("The app is older than its data"), and it can fail to open a lesson, because the coverage is a part of the graph.

**Not a part of S2:**

- The Trash has no screen before S7. Until then, the learner cannot restore a lesson or empty the Trash. The delete dialogs of the desktop say this.
- A plugin can save data with the id of a lesson in its own files. The app does not know these files. When the first version of a lesson is deleted, this data stays with the old id.

**S3. Phone stores.** Files: `apps/mobile/src/store/` (schema version 2), `mirror.ts` and `apps/mobile/src/solo/local-fetch.ts` (show synced lessons). Version 2 adds the origin `synced`, delete records, the Trash, folders, the review ledger, change numbers and outbox entities.
Acceptance:

- Version 1 data opens in version 2 with nothing lost. A crash in the migration keeps version 1. The migration calls `cleanStoredErrors` one time on each old row, and no raw provider text stays in the database file.
- The same store fields, marks, limits, Trash rules and picture rules as in S2. The phone calculates the hash of its old lines one time, in small parts, so that the screen does not stop.
- Each ledger line, each removal list and each graph state (`GraphSyncState`) has the id of its computer. Each ledger line keeps `carrier`. When the learner removes the computer, its list, its state and its ledger lines go away.
- **A false date.** A note with a time in the year 9999 starts one download of the full graph on each day, which can have 26 MB. Stop after some days when the graph hash of the computer stays the same.
- **Hostile computer:** a delete of all lessons, ideas and notes goes to the Trash, and the pictures stay. False text for known messages changes nothing. A bad record, a bad id and a list over each limit change nothing.
- A synced lesson shows without a computer and can continue. A change after a send keeps its outbox row. The mirror of a second computer changes no `synced` lesson, also with the same id and with an empty list.

Decisions of S3 (2026-12-28):

1. An old name has the change number 0, because its time is not known. Each name with a known time wins.
2. A version becomes a version of the learner only when the `trashKey` of its messages changes. A failed reply at the end, a switch of a drawing and a compaction marker keep the mark.
3. A merge can give a version another record id. The settings, the unknown fields and the jobs of the lesson stay with their version. The jobs of a version in the Trash wait with the id `trash_<key>`.
4. The limit of 200 MB for one family counts characters, not bytes. When a request is over it, the phone takes the delete records and no new version. The answer has `tooLarge`.
5. A false date: after 5 days with the same graph hash of the computer, the phone saves the state without `triedOn`. The daily download stops until that hash changes. The cost: when a clock is wrong by more than 5 days, the note arrives only after the next change of the graph on the computer.
6. After "Restore" of an idea or an argument, the phone always saves its id. It saves the premises and the conclusion of an argument only when a computer removed them. For a note, it saves the removal times. Thus a later sync does not remove them again.
7. When the learner removes a computer, the ideas that it removed stay in the Trash until their days end.
8. The hash of a line is empty until the first use of the solo mode or the first sync. A paired phone does not calculate hashes when it starts.
9. The phone writes the file again one time after the change to version 2, after the first screen. When this fails, the lessons open normally, and the next start tries again, with a maximum of 3 tries. A full disk is not a try.
10. The view of the graph calculates again only after a write (`total_changes()`).
11. An old outbox row `delete` and an old tombstone have no message ids. They delete nothing on a computer.
12. One computer can have 100,000 lines and 26 MB in the Trash for ideas and notes. The limit applies only when lines of this computer wait there already. Over it, the phone refuses the graph of this computer and changes nothing. With no waiting line, it accepts each removal, because the learner has nothing to free. It never erases a line to make space.
13. A broken row stays in the store and stops only its own lesson or list. "Restore all", "OK" and "Empty the Trash" return the lessons that they skipped. A broken job does not show, and a broken message does not count for a study day.
14. Before the change to version 2, the phone makes a copy of the store file (`local-store.db.before-v2`). The next good start deletes it. With no space, the change goes on without the copy.
15. An exception to "Delete records stay" (section 4): "Remove this computer" also drops the delete records of this computer that hold no message here, also when a record was applied. A lesson that this computer deleted can then come back from a second computer. Nothing is lost. S2 has the same rule.
16. S6 gets a better rule than the 5 days of decision 5: save the earliest refused time, and download again when the clock passes it.

Two texts of S3 are new. "A newer version of OrbiTutor saved these lessons. Update OrbiTutor on this phone." is not in "Error states". The study days of lessons on the phone show "The phone could not read your study days. Try again."

A proposal of S3, not decided: keep the file protection of today (the default of iOS) and the iOS backup of the phone store. Before the sync, the phone can have the only copy of a lesson. A real iPhone must confirm the protection class of the files.

**S4. Desktop sync service.** Files: new `packages/server/src/server/sync/` and `packages/server/src/routes/sync/`, `routes.json`, the mounts of both apps. The routes are not on the gateway allowlist yet.
Acceptance:

- Each request of section 1 with good, bad, repeated and too large bodies. `lesson-busy` for each type of running work. Stop the server after each write, start it again and repeat the request: the result is the same.
- **An import starts nothing.** Import a lesson with an open question, tool calls, a job result, a plugin submission, a demo and links. No turn, tool, job, extraction, plugin or network request starts.
- A false compaction marker, a missing plan, a ledger line, a removal list and an unknown field change nothing on the computer. A request with no device id gets 401. The web app answers 404.
- **Work and errors.** Check the bytes and the depth before `JSON.parse`. Run the parse and the merge where a time limit can stop them. Do not read all families for each request: keep the total of the records of unknown families. Catch each error for each family, not only `SyncRefusal`, and answer with a fixed code. One bad family does not stop the manifest.
- **The device id** (`carrier`) comes only from the token, never from the body.
- **Dead on arrival.** A full list of false delete records can delete a lesson that this device never had, with no notice. The answer names each received version that was deleted already, so that the phone can show the lesson. The lesson stays on its phone.
- **New delete records.** Limit the number of new delete records and of unknown families from one device. Each view of the graph reads the heads of all families. Test `forgetDevice` and the first read of the graph with 10,000 unknown families.
- **Limits before the write.** Check the limits for one day and in total before `receiveFamily`. When the write of `received.json` fails, the data is saved but not counted.
- **The cost of a small request.** A family with 80 versions of 2,000 messages takes about 1 second, also for an empty request. Put the read, the merge and the write where a time limit can stop them. Limit such requests for each family.
- **Saved files.** Never use `recordsOf` to find a saved version. Use the file and its messages (`versionNameOf`).
- **A raw record never syncs.** A family with a raw record in the lessons, in the Trash or in `pending` is `unreadable` for the sync. S2 has a test for the three places. Test them again with the requests of S4.
- **The delete request names the version.** It carries the version key that the dialog showed. The server refuses another version with "busy". Then a retry after a lost answer, or an old stopped delete, cannot select another version.
- **"Remove device".** Remove the token first, so that the device cannot write between two parts. Then await `forgetDevice`. Save "this device is being removed" before the first part, and continue at the next start (S4 or S5). Without this, a stop in the middle leaves records that can still stop a lesson.
- **The length of a step id** from another device has a limit of 200 characters.
- **Invisible characters.** Use the rule of `escapeTag` (`packages/core/src/quoted-text.ts`) for each quote tag. Remove the invisible characters from quoted titles and names, as `practice-source.ts` does.
- **A merged family that is too large** keeps all received versions out, also the ones that fit. Then `tooLarge` also counts versions that this computer had already. The answer must name only the versions that are not here.
- **Names in a normal lesson.** `newGraphContextMessage` puts names and statements into the prompt with no quotes. After S4 a phone can write these names. Quote them as in `newPracticeContextMessage`.
- **Free place for the learner.** Refuse the growth of a lesson by another device above about 14 MB. Then the learner can still add messages below the limit of 17 MB. A version of the learner has no such limit.
- **Pictures.** Calculate the SHA-256 of each picture and read its real type, also for `imageSnapshots`.
- A finished job that did not deliver its result yet makes the lesson `busy`. Without this rule, a false `steer_<jobId>` message can hide the real result (`steerDelivered`).
- **More imports that start no turn and no paid summary:** `lhQuestions`, the `stopReason` values `pending` and `deferred`, a side chat with `pending`, and a false `usage` or `cliContextWindow`.
- The ledger goes out only through `wireLedger`. A family goes out only through `versionsToSend`, `wireVersion` and `wireDeletes`. Each answer always has `full` and `early` of the merge, and `leftOut` or `placesLeftOut` of the computer, also when `full` is 0. A body with no version and no record is good, because all versions can be too large to travel. S2 saves no family that has no version, no Trash and no record.
- An old record with a raw provider error leaves the computer and the phone only with the fixed text. This includes old `toolResult` messages with raw provider text. A missing image gets the list.

Built in two parts. Part 1 (lessons, pictures, manifest) is merged (PR #71). Part 2 is in work: the graph, the folders and the practice routes, their hashes in the manifest, the delete request with the version, and "Remove device".

Decisions of S4, part 1 (2026-12-30):

1. A worker reads the body, checks its bytes, depth and values, parses it, reads the lesson, merges it and writes the new files to `sync/ready/`. A time limit of 60 seconds can stop it at each point. No lesson changes in this step.
2. The server then does one step with no `await`: the busy check, the check that no file changed, the limits, the count of the new data, and the names of the ready files. The sequence of the writes is the one of S2.
3. The worker reads the lesson again from the disk. The answer has the hashes of the disk. The practice results go to the ledger. A mark in `sync/practice/` is on the disk before the save, so the app also writes them after a stop.
4. The device id is in the header `x-orbitutor-sync-device`. A request with no device id gets 401.
5. `GET /api/sync/images/<sha256>` needs the query `family`, so the server reads one lesson and not all.
6. The proxy cuts a body at 26 MB with no error. Thus a body of 26 MB or more gets 413.
7. One request has at most one version. The answer names its place: `here`, `trash`, `deleted`, `too-large` or `full`.
8. Limits of the service: 200 requests for one lesson in 10 minutes, 16 places for waiting work (a lesson takes two), 2,000 unknown lessons for each phone, and 5,000 new delete records in one day.
9. The app saves the count of new data before the lesson. A stop between the two counts too much, never too little.
10. A reply of another device never gives the number of tokens for a summary, the window of the model or the number on the token meter.
11. The worker can use 2,048 MB. In Electron, the server and its workers share one memory area of 4 GB.
12. `rawStopReason` and `nestedCalls` do not travel. No screen shows them.
13. A good tool result with the raw words of a provider in its text does not change when it travels, because no lesson saves the results of those tools. The fixed forms `Research failed:`, `PDF failed:` and `FAILED:` get the fixed text.
14. The limit for the learner's place (about 14 MB, 4,500 messages, 800,000 values) counts the messages as the merge saves them.
15. While a version with missing practice results is in the Trash, one mark stays for the lesson and the phone. A restore completes it at the next run of the timer. When the version leaves the Trash for ever, the mark goes away.
16. A picture that a phone lost is a short text for the model.
17. Each write to `record.sync` keeps `mark` or `waits`, unless the learner continued the lesson. The writes are in `recordSyncOf`, `syncAfterServer` and `syncAfterRename`.
18. `needsContinuation` is false when the last reply or one of its results is received. A tool result from another device has the mark `received`.
19. The screen gets only yes or no (`waitsForLearner` of `GET /api/chats/<id>` and of the page). The device id stays on the server. The server refuses `continue` and the result of a job with 403 for such a lesson. A message, an answer and "Retry" of the learner work.

Not blocked: a plugin that the learner installed sees `record-changed` after an import, and it can start its own work. S5 decides about this.

For part 2:

- `receiveFamily` has no caller in the app now. Remove it, or use it.
- The limit of `/api/sync/organization` is 26 MB.
- Limit the width and the height of a picture. Today a PNG that says 60,000 x 60,000 pixels is accepted.

**S5. Gateway and permission.** Files: new `apps/desktop/electron/phone-access-sync.cjs`, `phone-access.cjs` (also its header), the Phone Access window (also the list "Arrived through this phone" and the names of removed phones), `.claude/claude-security-guidance.md`, `apps/mobile/docs/TRANSPORT-SECURITY.md`.
Acceptance:

- The allowlist has exactly the methods and paths of section 1. Encoded, double encoded and mixed-case paths get 404.
- No sync route answers before the yes on the computer, also not with a different status for a lesson that exists. Another data folder and a new pairing ask again. A new pairing gets new limits for its device, but the total of all phones stays.
- "Arrived through this phone" marks a lesson that also has messages from a computer.
- The permission goes away while a body arrives: nothing is written. A removed phone gets 401 in the middle of a sync.
- Parallel bodies, slow bodies, a false length and each limit of section 9 have a test. A device id header from the phone is dropped. The query `after` must have the form of a family id.

Rules from S4 for S5:

- Remove the header `x-orbitutor-sync-device` from each request of a phone, and set it from the token. Test it with other letter cases and with two headers. The sync routes trust this header.
- Permit one open request for each phone.
- Permit 600 requests in a minute.
- Set a time limit for the open body before the server reads it.
- The sync permission alone never starts a turn.
- Run the sequences 1 to 3 of the test "own messages in a new sequence" through the real gateway. Test the rename there too.
- Decide if a plugin gets `waitsForLearner` (the plugin question of S4).
- Call `forgetDevice` for "Remove device" (the acceptance rule of S4).
- Add to the threat model: "The sync routes trust the header `x-orbitutor-sync-device`. Only the gateway writes it."

**S6. Phone sync client.** Files: new `apps/mobile/src/sync/`, and integration tests in `packages/mobile-desktop-parity`.
Acceptance:

- Phone first and computer first with the golden data and the real desktop server. Cut the connection at each step of section 1. Two phone stores with one server, and one phone store with two servers. A restored data folder moves deleted lessons to the Trash and shows the notice. With three devices, a restored lesson can go to the Trash again, and nothing is lost.
- **Hostile server:** false hashes, a manifest without end, wrong ids, a body that is too large, a redirect and a slow answer. The phone keeps its data and stops with an error state. The same limits apply before `JSON.parse`, and the manifest has a maximum number of pages. The phone never uses a path or an id from an answer without the check of its form.
- The phone sends only the versions of `versionsToSend`. When the delete records and a version do not fit in one body, the records go alone.
- The phone saves `SettledHashes` for each computer and each record after a complete sync, and it uses `mustSync`. It calculates the hash for `sent` before it merges the answer. A lesson with settled hashes counts as equal for `graphToSend`. `leftOut` has two numbers: the lessons that are too large (`tooLarge`) and the items over a list (`tooMany`). When `full` or one of them is not 0, the learner sees error state 16 for the lesson, and the outbox row does not try again without a change.
- **Notices.** Show a new notice for each version in `movedToTrash`, also when it was in the Trash already. The notice shows the number of hidden ideas before the days start.
- **A wrong clock.** `early` of each merge, on the two devices, goes into `settledHashes`. The result of `receiveGraph` goes complete into `graphStateAfter` (`got`). The ledger needs the same rule for a line in the future. Call `correctNumbers` before each sync.
- **A hostile computer.** Use the same parser, limits and form checks as for a phone. Show that the name of an idea came from another device. When the learner deletes a false idea or a false argument, its id also blocks the true one, so the message must say this. Decide here whether the practice lines of a computer count after the learner deletes their lesson: `countedEvents` reads `device` and not `carrier`.
- **An empty reply.** A received reply that has only thinking goes to a provider with no content. Test one real `pi-messages` request with it.
- A line that failed with a reason that stays does not travel again without a change.
- A family or a graph that always fails starts no endless transfer and does not stop the others.
- Three devices: a false text, a false delete record and a false argument arrive before the true ones.
- False text for a known message id arrives from a second computer before the true text: the phone shows the difference. A line that always fails starts no second graph transfer.
- The time for the hash and the sync of 100 lessons and of a graph with 20,000 lines on the owner's iPhone is measured and recorded.

Rules from S3 for S6:

- Use `sync.families.receive`, `sync.graph.receive`, `sync.organization.receive` and `sync.practice.receive`. They get the body as it arrived.
- Emit `chats-changed` after a sync. The stores do not emit it.
- Do not merge a lesson while a reply or an assistant runs in it, because its record id can change.
- Confirm and drop the outbox rows `delete` that have no family.
- Save a picture before its lesson. After a stop between the two, the file stays with no user and needs a cleanup.
- Save a picture only while its lesson is saved, or check the pictures again after the save. Without this, another lesson can remove the same file between the two steps.
- Limit the number of families and the total bytes from one computer. S3 limits only one family.
- Check the size of a picture before the download and before `atob`. Check its first bytes against its type. Get only pictures that a saved lesson uses.
- Measure `strangeFamilies` with 10,000 delete records.
- Catch each error for each lesson. `receive` and `deleteChat` can throw a `TypeError` for a lesson with a wrong part in its data.
- Give an error state to `tooLarge`, `unreadable`, `newer`, a broken list (`brokenRows()`) and `graph-trash-full`. Proposed text for the last one: "The Trash is full. Restore or erase the ideas in it, and then sync again." The message must also name the computer and say that its new ideas wait.
- The next sync repairs a broken removal list, graph state or last hash itself. Only the message is necessary.
- After `graph-trash-full`, the refused sync saves no state, so each sync can download up to 26 MB again. Save the refusal and the graph hash of the computer. Get the graph again only when this hash changes, or when the Trash has fewer lines of this computer.
- Use the rule of decision 16 of S3 for a false time.
- Do the measurements of the Trash and the pictures again on the iPhone.

Rules from S8 for S6:

- **S6-1 (must).** A computer cannot write practice lines that look like the lines of the learner. A `completed` or `review` line gets the mark of the lesson or message that it comes from, or the phone skips what has a `carrier`. This is for the first read of the due list and for the end of each turn.
- **S6-2.** The sync does not merge a lesson while it is busy. If it does, a message of a computer can get `madeOn: "phone"`.
- **S6-3.** Folder names from a computer go through `syncName`.
- **S6-4.** Folder changes add no `outbox` row. The sync client must find them in another way.
- **S6-5.** After each merge, the sync client calls `turns.forget(ids)` for the changed lessons. If not, a lesson with an unanswered message shows no "Try again" until the next start of the app.
- **S6-6.** A practice session has the family id of its lesson as `lessonChatId`, never the id of a copy. A copy can get another id after a delete. `startStepPractice` saves the family id, on the phone and on the desktop. A received session can still name a copy, so the sync must change that id to the family id on arrival. The desktop has the same need: `recordPracticeReviews` uses the saved id as it is.

Rules from S4 for S6:

- Save the mark `waits` in the store of the phone, and then move the field from `MergedVersion` to `SyncVersion`.
- Pass `waitsForLearner` of the first read to `SessionModel`, so that the phone asks for nothing that the server refuses.
- Use the same rule for a rename on the phone: the lesson still waits.
- `lesson-turns.ts` uses `needsContinuation` to show "Try again" after a stop. A lesson of the computer that ends with a received tool result shows no "Try again" on the phone. The learner can write a message. Decide if the phone shows "Try again" there. This is a click of the learner, so it is permitted.
- The owner must approve the text "This lesson has changes from another device. Send a message to continue it." (the refusal of the server).
- The token meter of the phone shows no number until the first own reply.
- After "Restore", call `finishPractice`. Now the timer does it in an hour or less.

**S7. Phone and desktop screens.** Files: `apps/mobile/src/app/` (Settings, "Where lessons run", lesson list, Trash), the Trash and the notice on the desktop (`packages/ui`), and `apps/mobile/src/lib/user-error.ts`.
Acceptance:

- The list "Arrived through this phone" shows the mark for lessons with computer messages, also after a new pairing. The limits for all phones do not start again.
- A real idea shows no false words after a phone sends a line with no provenance for it.
- "Sync now", the last sync time and the waiting count. Each error state shows its message in a test.
- The notice shows the exact list of lessons that the sync moved. "Restore all" restores only this list. "Turn off sync" stops the sync for this phone. The days start with "OK" and not in a hidden window. A second notice for the same lesson shows after a new delete. After "Restore", the app says when some ideas did not come back. The app can say that another device still shows the ideas of a deleted lesson (the cost in section 4).
- A name with HTML, Markdown, a link, a line break or right-to-left characters shows as plain text.
- S6 can end before S5, so S7 tests the permission, the limits and a removed phone through the real gateway. The owner approves a mockup before the build.

Added from S3 and by the owner (2026-12-28):

- Use `families.trash()`, `startTrashDays`, `restore` and `sync.emptyTrash()`, and the same names in `sync.graph`. `startTrashDays`, `restore` and `emptyTrash` of the lessons return the lessons that did not change. Show them.
- An `unreadable` lesson needs a clear text.
- Tell the learner that the lessons and ideas of a removed computer stay.
- The Practice tab of the phone gets a row menu for practice sessions.

Added from S4:

- The desktop screen shows a broken picture for a lost picture. Show the text of error state 19.

**S8. Practice, folders and delete on the phone alone.** Files: `apps/mobile/src/solo/` (also `lesson-turns.ts`), the delete and folder screens.
Acceptance: a solo lesson writes `completed` and `review` events. The due list works without a computer. A lesson delete has the two modes of the desktop, writes a delete record with the message ids and uses the Trash. Opening a lesson with an unanswered message writes nothing. A move of a lesson to a folder goes through `moveVersion`, and a test shows that the lesson has no `carrier` after it. New messages have `madeOn: "phone"`. A test reads the real request body to each provider, on both apps, and finds no `madeOn`.

Built (PR #69). A delete on the phone also stops for a busy copy of the lesson. It stops a graph update and waits a maximum of 10 seconds for a summary. The failed reply of an unanswered message is only on the screen until the next input of the learner. A practice start is one transaction, so a failed start leaves nothing in the Trash. A practice session keeps the text that it took from a lesson, also when that lesson is deleted later, because it is a separate session. The due list does not read the messages, so it can show a lesson with broken messages.

Rules from S3 for S8:

- Use `families.change(id, rule)` with `moveVersion` to move a lesson. A change of a folder needs `nextChange` (an export of the sync rules since S2).
- The graph tools of the teacher must not see hidden ideas.
- A broken lesson, or one of a newer app, cannot be deleted: `deleteChat` throws `LessonUnavailableError` with a `state`. Show a clear message.
- The phone engine must give `keepRedundantChains` from the store to the extraction.

**S9. Proof and release gate.** Files: tests and documents only.
Acceptance: all data-loss tests of `apps/mobile/docs/PRD.md` on a real iPhone and a **copy** of a data folder, never the owner's real one. Both owner cases (phone first, computer first). A restored desktop backup and a restored iPhone backup. The export of all lessons works. Then the owner can permit the release of the phone alone.

## Decisions of the owner

The owner agreed with all five on 2026-12-27.

1. **You use the same lesson on the phone and on the computer before they sync. What do you want to see?** Recommendation: two lessons. Consequence: nothing is lost, but you delete the version that you do not want. The computer's version normally stays first, but a false or wrong version can take its place in the list.
2. **You delete a lesson on one device, but you continued it on the other. Which one wins?** Recommendation: the lesson stays. Consequence: you must delete it again if you do not want it.
3. **Do you want the same settings on both devices?** Recommendation: no, settings do not sync. Consequence: you change a setting on each device, and a stolen phone cannot change the settings of your computer.
4. **Does sync start by itself?** Recommendation: ask one time on each device, and then sync automatically. Consequences:
   - "Remove" in Phone Access stops the sync, but it does not erase the lessons that are already on the phone.
   - The teacher on one device reads the text that comes from the other device. The teacher of the computer can read files, and the limit for folders is off by default. Set the allowed folders before you permit sync.
   - A stolen, unlocked phone can add false lessons and results until you remove it. Then you delete them yourself in the list "Arrived through this phone".
5. **You delete a lesson. What occurs?** Recommendation: it goes to the Trash on each device, and you can restore it for 30 days. Consequences:
   - No device can erase the lessons of the other one. A deleted lesson stays there until the 30 days end or you empty the Trash.
   - This is new on the desktop, also without a phone: today a delete there is final at once.
   - "Restore" brings back the ideas too, but not when each device already emptied its Trash.

## Not checked

- The speed of the hash and of a large SQLite write on an iPhone. S1 measured the hash only in Node, with and without its JIT compiler.
- The answer of a real provider to a lesson with received replies. S1 checked the real requests of pi-ai, but it sent none of them.
- That `fsync` in Node reaches the disk hardware on all three desktop systems.
- The behavior of iOS backups with the phone's database and Keychain (this comes from memory).
- The numbers in the limits of section 9. They come from the largest measured lesson and the current gateway limit, not from a load test.
- The rule that macOS and Windows see two ids with different case as one file. It is the normal setting, but a disk can have another one.
