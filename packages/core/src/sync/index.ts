/**
 * The public interface of the sync rules (ADR 0005). The desktop stores, the
 * phone stores and the sync routes use only these names. The other exports of
 * this folder are for its own files and tests.
 *
 * Do not export this file from `@orbitutor/core`: the web client does not sync.
 */
export { SYNC_LIMITS } from "./limits.ts";
export { asOwn, isOwn, type Mark, type Marked } from "./budget.ts";
export { mustSync, settledHashes, type SettledHashes } from "./settled.ts";
export { SyncRefusal } from "./types.ts";
export type { Arrival, DeleteRecord, DeviceKind, MergedVersion, Numbered, OtherText, RefusalCode, SyncClock, SyncFamily, SyncSideChat, SyncVersion, TrashedVersion, WireDelete, WireFamily } from "./types.ts";

// Ids and pictures.
export { acceptsFamilyId, handoffIdOf, isCopyId, sameFileId } from "./ids.ts";
export { attachImages, imageIdOf, type ImageBytes } from "./images.ts";

// The parser: each received record goes through it first. `receiveGraph` calls the one of the graph.
export { parseFamily, parseOrganization, parseSkipped } from "./parse.ts";
export { teacherTexts, type TeacherText } from "./teacher-text.ts";

// Lessons, deletes and the Trash.
export type { Budget } from "./budget.ts";
export { isLessonSize } from "./message.ts";
export { comparedOf, isStartOf, messagesHash, versionOfRecord, versionsToSend, wireVersion, type Compared } from "./version.ts";
export {
	continueVersion,
	copyRecordId,
	correctNumbers,
	deleteVersion,
	familyHash,
	leftOut,
	mergeFamily,
	moveVersion,
	nameHash,
	newFamily,
	nextChange,
	recordsOf,
	renameVersion,
	restoreVersion,
	settleFamily,
	type LeftOut,
	type MergeResult,
	type VersionRecord,
} from "./lesson.ts";
export { emptyTrash, isDeleted, isNewTrashDay, passTrashDay, startTrashDays, trashKey, wireDeletes, type LeftTrash } from "./deletes.ts";

// The knowledge graph and the imported notes.
export {
	fromStoredLine,
	graphHash,
	toStoredLine,
	wireGraph,
	withFamilyIds,
	type Carried,
	type GraphLines,
	type LineKind,
	type Need,
	type RemovalList,
	type SkippedLine,
	type SkipReason,
	type StoredLine,
	type WireGraph,
	type WireNote,
} from "./graph-lines.ts";
export { receiveGraph, type GraphMergeContext, type ReceivedGraph } from "./graph-merge.ts";
export { graphStateAfter, graphToSend, mustGetGraph, skippedCounts, type AgreedFamilies, type GraphAnswer, type GraphSyncState } from "./graph-transfer.ts";
export { eraseAfterTrash, graphView, type GraphView } from "./graph-view.ts";

// Folders and practice results.
export { emptyOrganization, mergeOrganization, organizationHash, placesLeftOut, shownOrganization, wireOrganization, type FolderState, type OrganizationMergeResult, type SyncFolder, type SyncOrganization, type SyncPlacement } from "./organization.ts";
export { countedEvents, ledgerHash, newCompletedLines, newLedgerLines, newReviewLines, ownPracticeLines, parseLedger, wireLedger, type PracticeContext, type PracticeVersion } from "./practice.ts";
