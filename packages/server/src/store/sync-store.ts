/**
 * The store of the sync (ADR 0005): the families, the Trash, the removal list
 * and the state of the graph. The desktop keeps them in files. An app with no
 * Trash uses `noSyncStore`: a delete there is final, and nothing syncs.
 */
import { removeLeftoverTempsIn } from "./atomic-write.ts";
import { isGraphSynced } from "./graph-format.ts";
import { graphStamp, readGraphLines, startGraphSync } from "./graph.ts";
import { commitOrganization, readSyncedOrganization } from "./source-organization.ts";
import { forgetPracticeLines } from "./practice-reviews.ts";
import { commitGraph } from "./graph-sync.ts";
import { readJobsOnce } from "./jobs.ts";
import { familiesChangedAt, PRACTICE_MARKS_DIR } from "./sync-files.ts";
import { checkFamily, familyIdOf, isInTrash, knowsFamily, lessonIndex, readFamily, recordIdsOf, versionKeyOf, versionNameOf } from "./sync-load.ts";
import { recoverFamilies, updateFamily } from "./sync-records.ts";
import { receivedTotals } from "./sync-received.ts";
import { cleanReady } from "./sync-commit.ts";
import { cleanPictures } from "./sync-pictures.ts";
import { commitLesson, isUnchanged } from "./sync-receive.ts";
import { addRemoved, checkRemoved, readRemoved } from "./sync-removed.ts";
import { eraseFromTrash, finishErasing, forgetDevice, hidingFamilies, hidingStamp, isDeletedHere, listTrash, passDay, restoreFromTrash, startDays } from "./sync-trash.ts";

/** Removes the pictures and the ready files that no lesson took, and the half files that a stop left beside the practice marks. */
function cleanFolders(): void {
	cleanPictures();
	cleanReady();
	removeLeftoverTempsIn(PRACTICE_MARKS_DIR);
}

const files = {
	/** False: a delete is final, and the other functions have no data. */
	hasTrash: (): boolean => true,

	// The families.
	familyIdOf,
	/** Finds the records of a family in the lessons. The answer reads the folder one time. */
	lessonFinder(): (family: string) => string[] {
		const index = lessonIndex();
		return (family) => recordIdsOf(family, index);
	},
	knowsFamily,
	readFamily,
	checkFamily,
	versionNameOf,
	versionKeyOf,
	isInTrash,
	/** What the learner does. For the data of another device, use `commitLesson`. */
	updateFamily,
	commitLesson,
	isUnchanged,
	cleanFolders,
	isDeletedHere,
	recoverFamilies,
	forgetDevice,
	forgetPracticeLines,
	readJobsOnce,

	// The Trash.
	listTrash,
	startDays,
	restoreFromTrash,
	eraseFromTrash,
	passDay: (today?: string): number => passDay(today),
	finishErasing,

	// The graph and the folders.
	isGraphSynced,
	startGraphSync,
	readGraphLines,
	graphStamp,
	familiesChangedAt,
	hidingFamilies,
	hidingStamp,
	readRemoved,
	addRemoved,
	checkRemoved,
	readSyncedOrganization,
	commitGraph,
	commitOrganization,

	// The limits.
	receivedTotals,
};
export type SyncStore = typeof files;
export const syncStore: SyncStore = files;

const noSync = (): never => {
	throw new Error("This app does not sync.");
};
/** For an app with no Trash, for example the web app. Its stores do not change. */
export const noSyncStore: SyncStore = {
	hasTrash: () => false,
	familyIdOf: (recordId) => recordId,
	lessonFinder: () => (family) => [family],
	knowsFamily: () => false,
	readFamily: noSync,
	checkFamily: noSync,
	versionNameOf: noSync,
	versionKeyOf: () => undefined,
	isInTrash: () => false,
	updateFamily: noSync,
	commitLesson: noSync,
	isUnchanged: () => true,
	cleanFolders: () => undefined,
	isDeletedHere: () => false,
	recoverFamilies: () => 0,
	forgetDevice: async () => 0,
	forgetPracticeLines: () => undefined,
	readJobsOnce: (work) => work(),
	listTrash: () => [],
	startDays: noSync,
	restoreFromTrash: noSync,
	eraseFromTrash: noSync,
	passDay: () => 0,
	finishErasing: () => 0,
	isGraphSynced: () => false,
	startGraphSync: noSync,
	readGraphLines: noSync,
	graphStamp: () => "",
	familiesChangedAt: () => 0,
	hidingFamilies: () => new Map(),
	hidingStamp: () => "",
	readRemoved: () => ({ ids: [], notes: [] }),
	addRemoved: () => undefined,
	checkRemoved: () => undefined,
	readSyncedOrganization: noSync,
	commitGraph: noSync,
	commitOrganization: noSync,
	receivedTotals: () => ({ dayBytes: 0, totalBytes: 0, totalLessons: 0, dayDeletes: 0 }),
};
