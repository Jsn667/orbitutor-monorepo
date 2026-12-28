/** The longest name of a lesson or a folder, in UTF-16 units. The sync has the same limit (ADR 0005, section 9). */
export const LESSON_NAME_CHARS = 200;

/** Cuts a name that is too long. It never leaves the first half of a character pair at the end. */
export function cutName(name: string, max: number = LESSON_NAME_CHARS): string {
	return name.length <= max ? name : name.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}
