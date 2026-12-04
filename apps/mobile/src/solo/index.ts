/**
 * The fetch of the lessons on this phone (issue 12). The lesson engine is
 * large, so it loads at the first request, not when the app starts.
 */
export const phoneLessonFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	(require("./phone-lessons") as typeof import("./phone-lessons")).phoneLessonFetch(
		input,
		init,
	)) as typeof globalThis.fetch;
