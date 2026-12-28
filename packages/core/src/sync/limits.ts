/**
 * The limits of the sync (ADR 0005, section 9). Each number that a parser, a
 * merge or a route uses is here. A limit counts the data of the other device.
 * The learner's own data on this device has no limit.
 */
const MB = 1024 * 1024;

export const SYNC_LIMITS = Object.freeze({
	/** One version of a lesson, as it travels. */
	versionBytes: 26 * MB,
	messages: 5_000,
	textChars: 1_000_000,
	planSteps: 500,
	planEdges: 2_000,
	sideChats: 500,

	/** One family, from the other device. */
	versions: 20,
	deletes: 200,
	familyBytes: 200 * MB,

	jsonDepth: 40,

	graphBytes: 26 * MB,
	graphLines: 100_000,
	premises: 20,
	graphTextChars: 5_000,
	/** The arguments on one path of the graph. */
	chainDepth: 500,

	organizationBytes: 1 * MB,
	folders: 2_000,
	folderLevels: 20,
	nameChars: 200,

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
