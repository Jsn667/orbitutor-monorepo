/**
 * How the stores of the sync read a saved JSON text (ADR 0005, slice S3).
 *
 * A text that is broken, or that has another shape than the store wrote, is a
 * broken row. No code removes it, because it can be of the learner. A lesson
 * with a broken row is `unreadable`. In a list, only the broken row stays out.
 */
export class BrokenRowError extends Error {
	/** A code with no text of the learner. */
	readonly code = "unreadable";
	constructor() {
		super("A saved row cannot be read.");
		this.name = "BrokenRowError";
	}
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export const isMessage = (value: unknown): boolean =>
	isRecord(value) && typeof value.id === "string" && typeof value.role === "string";

/** The value of a saved text, or null for a broken row. */
export function savedOrNull<T extends object>(
	json: string,
	isGood: (value: Record<string, unknown>) => boolean,
): T | null {
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch {
		return null;
	}
	return isRecord(value) && isGood(value) ? (value as T) : null;
}

/** The value of a saved text. A broken row throws `BrokenRowError`. */
export function saved<T extends object>(
	json: string,
	isGood: (value: Record<string, unknown>) => boolean = () => true,
): T {
	const value = savedOrNull<T>(json, isGood);
	if (value === null) throw new BrokenRowError();
	return value;
}
