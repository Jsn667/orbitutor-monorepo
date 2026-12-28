/**
 * The limits of the sync (ADR 0005, section 9). Each number that a parser, a
 * merge or a route uses is here. A limit counts the data of the other device.
 * The learner's own data on this device has no limit. `budget.ts` has the rule
 * for a list that is too long.
 */
import type { Budget } from "./budget.ts";
import { LESSON_NAME_CHARS } from "../lesson-name.ts";

const MB = 1024 * 1024;

export const SYNC_LIMITS = Object.freeze({
	/** One version of a lesson, as it travels. */
	versionBytes: 26 * MB,
	messages: 5_000,
	textChars: 1_000_000,
	planSteps: 500,
	planEdges: 2_000,
	/** The messages of a lesson. The other bytes of a version are for the lists below and the plan. */
	lessonBytes: 17 * MB,
	lessonValues: 1_000_000,
	planBytes: MB / 2,
	/** The side chats of a version, without their messages. */
	sideChats: 1_000,
	sideChatBytes: 3 * MB,
	/** The messages of all side chats of a version. */
	sideMessageBytes: 2 * MB,
	/** The JSON values in each list of a version. */
	itemValues: 150_000,
	/** The usage lines of a version, and the extraction lines. */
	usageLines: 10_000,
	usageBytes: MB,

	/** The versions of one family that travel. */
	versions: 40,
	/** The delete records of one family that travel, and their message ids. */
	deletes: 1_000,
	deleteIds: 500_000,
	deleteBytes: 24 * MB,
	familyBytes: 200 * MB,
	/** The delete records for lessons that a device never had, and their message ids. */
	strangeDeletes: 10_000,
	strangeDeleteIds: 1_000_000,

	jsonDepth: 40,
	jsonValues: 2_000_000,

	graphBytes: 26 * MB,
	graphLines: 100_000,
	/** The deletes of notes in one removal list. The list of ids has the limit of the lines. */
	removedNotes: 20_000,
	/** The other names of one idea, and the evidence of one line. */
	aliases: 1_000,
	points: 5_000,
	premises: 20,
	graphTextChars: 5_000,
	/** The steps of the calculation that hides redundant arguments. With more steps, the app shows all arguments. */
	viewSteps: 2_000_000,

	organizationBytes: 26 * MB,
	/** With the deleted folders. */
	folders: 10_000,
	/** The folders and names of the imported notes. */
	places: 20_000,
	folderLevels: 20,
	nameChars: LESSON_NAME_CHARS,
	fileNameChars: 255,

	practiceBytes: 26 * MB,
	imageBytes: 2 * MB,
	stagingBytes: 200 * MB,

	requestsPerMinute: 600,
	bodyMs: 120_000,
	newBytesPerDay: 2 * 1024 * MB,
	newBytesTotal: 10 * 1024 * MB,
	newLessonsTotal: 10_000,
	freeDiskBytes: 1024 * MB,

	/** The days that a version stays in the Trash after the notice. */
	trashDays: 30,
	/** How far a change number can be in front of the receiver's clock. */
	clockAheadMs: 24 * 60 * 60 * 1000,
	/** The end of the year 9999. */
	lastTime: 253_402_300_799_999,
});

/**
 * The list of each kind that travels in one body, for `budget.ts`. The lists of
 * one body fit in it together. The graph leaves a place for its removal list.
 */
export const BUDGETS = {
	versions: { items: SYNC_LIMITS.versions },
	deletes: { items: SYNC_LIMITS.deletes, bytes: SYNC_LIMITS.deleteBytes, values: SYNC_LIMITS.deleteIds },
	strangeDeletes: { items: SYNC_LIMITS.strangeDeletes, values: SYNC_LIMITS.strangeDeleteIds },
	/** The messages of one lesson. A practice source is small, and it is not in the limit. */
	lesson: { items: SYNC_LIMITS.messages, bytes: SYNC_LIMITS.lessonBytes, values: SYNC_LIMITS.lessonValues },
	plan: { items: 1, bytes: SYNC_LIMITS.planBytes, values: SYNC_LIMITS.itemValues },
	sideChats: { items: SYNC_LIMITS.sideChats, bytes: SYNC_LIMITS.sideChatBytes, values: SYNC_LIMITS.itemValues },
	sideMessages: { items: SYNC_LIMITS.messages, bytes: SYNC_LIMITS.sideMessageBytes, values: SYNC_LIMITS.itemValues },
	usage: { items: SYNC_LIMITS.usageLines, bytes: SYNC_LIMITS.usageBytes, values: SYNC_LIMITS.itemValues },
	pictures: { items: SYNC_LIMITS.messages },
	/** The other texts do not travel. */
	otherTexts: { items: SYNC_LIMITS.messages, bytes: SYNC_LIMITS.lessonBytes },
	graph: { items: SYNC_LIMITS.graphLines, bytes: SYNC_LIMITS.graphBytes - 5 * MB, values: SYNC_LIMITS.jsonValues - 250_000 },
	/** A rename changes the size of a folder. Thus only the count is a limit, and the longest names fit in one body. */
	folders: { items: SYNC_LIMITS.folders },
	places: { items: SYNC_LIMITS.places },
	ledger: { items: SYNC_LIMITS.graphLines, bytes: SYNC_LIMITS.practiceBytes - MB },
} as const satisfies Record<string, Budget>;
