/**
 * The limits of the sync (ADR 0005, section 9). Each number that a parser, a
 * merge or a route uses is here. A limit counts the data of the other device.
 * The learner's own data on this device has no limit.
 */
import { LESSON_NAME_CHARS } from "../lesson-name.ts";

const MB = 1024 * 1024;

export const SYNC_LIMITS = Object.freeze({
	/** One version of a lesson, as it travels. */
	versionBytes: 26 * MB,
	messages: 5_000,
	textChars: 1_000_000,
	planSteps: 500,
	planEdges: 2_000,
	sideChats: 500,

	/**
	 * One family, from one device. Each phone has its own count, so a false phone
	 * cannot use the count of another one. A computer also sends what its phones made.
	 */
	versions: Object.freeze({ phone: 20, computer: 100 }),
	/**
	 * These records travel in one list, and the sender cuts it at this limit. Thus
	 * the limit is the same for a phone and a computer, and no list is refused.
	 */
	deletes: 1_000,
	/** The message ids in these delete records. */
	deleteIds: 500_000,
	familyBytes: 200 * MB,
	/** The delete records of one device for lessons that this device never had, and their message ids. */
	strangeDeletes: 10_000,
	strangeDeleteIds: 1_000_000,

	jsonDepth: 40,
	jsonValues: 2_000_000,

	graphBytes: 26 * MB,
	graphLines: 100_000,
	/**
	 * The part of a graph body for the lines that came from other devices. The
	 * rest is for the learner's own lines. A line counts as `graphLineBytes` or more.
	 */
	graphOtherBytes: 14 * MB,
	graphLineBytes: 280,
	premises: 20,
	graphTextChars: 5_000,
	/** The steps of the calculation that hides redundant arguments. With more steps, the app shows all arguments. */
	viewSteps: 2_000_000,

	organizationBytes: 16 * MB,
	/** From one device, with the deleted folders. The sender cuts its list at this limit. */
	folders: 20_000,
	/** The folders and names of the imported notes, from one device. */
	places: 50_000,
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
