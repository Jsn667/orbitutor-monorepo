/**
 * The API this app serves, for proxy.ts: the generated mounts (mounts.json
 * `include`) and the app's own routes (mounts.json `own`). Any other /api
 * path answers 404 before the session check, signed in or not (decision:
 * out-of-scope and unmounted routes are simply not there).
 *
 * Patterns are Next's: `[id]` is one segment, `[...rest]` one or more.
 * Pure: proxy.ts imports it.
 */
import mounts from "../mounts.json" with { type: "json" };
import { testModeAllowed } from "./test-mode.ts";

const SEGMENT = /^\[[^.\]]+\]$/;
const CATCH_ALL = /^\[\.\.\.[^\]]+\]$/;

type Matcher = (segments: readonly string[]) => boolean;

function matcher(pattern: string): Matcher {
	const parts = pattern.split("/").filter(Boolean);
	return (segments) => {
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i]!;
			if (CATCH_ALL.test(part)) return segments.length > i;
			if (i >= segments.length) return false;
			if (!SEGMENT.test(part) && part !== segments[i]) return false;
		}
		return segments.length === parts.length;
	};
}

/** Every API route pattern this app serves. */
export const SERVED_API_PATTERNS: readonly string[] = [...mounts.own, ...mounts.include];
/** Mounted routes served only to the test harness (a diagnostic the smoke
 * run uses): 404 unless testModeAllowed(), so never in a normal production
 * build. */
export const TEST_ONLY_API_PATTERNS: readonly string[] = mounts.testOnly ?? [];
const MATCHERS = SERVED_API_PATTERNS.filter((p) => !TEST_ONLY_API_PATTERNS.includes(p)).map(matcher);
const TEST_ONLY_MATCHERS = TEST_ONLY_API_PATTERNS.map(matcher);

/** Whether `pathname` (an /api path, percent-encoded as received) is one of
 * this app's routes. Next decodes dynamic segments, so matching runs on the
 * decoded segments; a trailing slash is ignored. */
export function isServedApiPath(pathname: string): boolean {
	let segments: string[];
	try {
		segments = pathname.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
	} catch {
		return false;
	}
	if (MATCHERS.some((match) => match(segments))) return true;
	return testModeAllowed() && TEST_ONLY_MATCHERS.some((match) => match(segments));
}

const NOT_FOUND_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** 404 JSON for an /api path this app does not serve; null otherwise. */
export function unservedApiRefusal(pathname: string): Response | null {
	return isServedApiPath(pathname) ? null : Response.json({ error: "Not found" }, { status: 404, headers: NOT_FOUND_HEADERS });
}
