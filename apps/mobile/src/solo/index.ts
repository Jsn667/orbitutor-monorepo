/**
 * The lessons on this phone (issue 12). The lesson engine is large, so it
 * loads at the first use, not when the app starts.
 */
const load = () =>
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	require("./phone-lessons") as typeof import("./phone-lessons");

export const phoneLessonFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
	load().phoneLessonFetch(input, init)) as typeof globalThis.fetch;
export const phoneLessons = () => load().phoneLessons();
/** Why `phoneLessons` gives null. */
export const storeRefusal = () => load().storeRefusal();
