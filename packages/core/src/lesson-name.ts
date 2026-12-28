/** The longest name of a lesson or a folder, in UTF-16 units. The sync has the same limit (ADR 0005, section 9). */
export const LESSON_NAME_CHARS = 200;

/** Cuts a name that is too long. It never leaves the first half of a character pair at the end. */
export function cutName(name: string, max: number = LESSON_NAME_CHARS): string {
	return name.length <= max ? name : name.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}

/**
 * A name as the sync sends it. A control character or one half of a pair needs
 * six bytes in JSON, so it does not travel. A name with a visible character keeps one.
 */
export const syncName = (name: string): string =>
	cutName(
		name
			.trim()
			.replace(/\s/g, " ")
			// eslint-disable-next-line no-control-regex
			.replace(/[\u0000-\u001F\u007F\uD800-\uDFFF]/gu, "\uFFFD"),
	);
