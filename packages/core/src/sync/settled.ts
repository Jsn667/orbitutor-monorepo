/**
 * When a record must travel again (ADR 0005, sections 6 and 9). Pure functions.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * A device refuses a time that is too far in the future. The next sync cannot
 * know when a wrong clock is correct again. Thus it tries one time on each day.
 */
export const dayOf = (now: number): number => Math.floor(now / DAY_MS);

/** The hashes of the last complete sync of one record. The phone saves them for each computer. */
export interface SettledHashes {
	/** The hash of what the phone sent. */
	mine: string;
	/** The hash of what the phone received. */
	theirs: string;
	/** The day of the sync. It is there only when one device refused a time. */
	triedOn?: number;
}
export interface CompleteSync {
	/**
	 * The hash of the body that the phone sent, from BEFORE it merged the answer.
	 * The answer can change what the phone sends: a side chat from the Trash can
	 * go into a received lesson. With the hash from after the merge, this change never travels.
	 */
	sent: string;
	/** The hash of the body that the phone received, from after the merge on the computer. */
	received: string;
	/** True when the merge on one of the two devices gave `early`. */
	early: boolean;
	/** The clock of the phone. */
	now: number;
}
export const settledHashes = ({ sent, received, early, now }: CompleteSync): SettledHashes => ({ mine: sent, theirs: received, ...(early ? { triedOn: dayOf(now) } : {}) });

/** True when a refusal because of the time was on another day. */
export const canTryAgain = (saved: { triedOn?: number } | null, now: number): boolean => saved?.triedOn !== undefined && saved.triedOn !== dayOf(now);

/**
 * True when a record must travel. Two full devices can have different hashes for
 * ever. When nothing changed after the last complete sync, nothing travels.
 */
export const mustSync = (mine: string, theirs: string, saved: SettledHashes | null, now: number): boolean =>
	mine !== theirs && (saved?.mine !== mine || saved.theirs !== theirs || canTryAgain(saved, now));
