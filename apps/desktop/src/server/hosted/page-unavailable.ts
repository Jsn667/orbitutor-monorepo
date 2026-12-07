/**
 * Pages on a machine that cannot serve the user right now (a replayed
 * request whose owner is busy, a full machine, a drain): proxy.ts answers
 * the ownership step's 503 with Retry-After instead of rendering the error
 * page. A page navigation gets a minimal HTML page that retries by itself
 * (`<meta http-equiv="refresh">`, no client JS); other requests (RSC
 * fetches, prefetches) keep the JSON refusal. A fly-replay response passes
 * through untouched (Fly's proxy replays it).
 */
import { FLY_REPLAY, RETRY_AFTER_S } from "./ownership.ts";

/** The HTML wording (coordinator, WS15 brief). */
const RESTARTING_TEXT = "OrbiTutor is restarting, retrying…";

function restartingHtml(seconds: number): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta http-equiv="refresh" content="${seconds}"><title>OrbiTutor</title></head><body><p role="status">${RESTARTING_TEXT}</p></body></html>`;
}

/** A top-level document navigation (not an RSC fetch or a prefetch). */
export function isPageNavigation(request: Request): boolean {
	if (request.headers.has("rsc") || request.headers.has("next-router-prefetch")) return false;
	const mode = request.headers.get("sec-fetch-mode");
	if (mode !== null) return mode === "navigate";
	return (request.headers.get("accept") ?? "").includes("text/html");
}

/** The response for a page request the ownership step refused. */
export function pageUnavailableResponse(request: Request, refusal: Response): Response {
	if (refusal.headers.has(FLY_REPLAY)) return refusal;
	if (!isPageNavigation(request)) return refusal;
	const parsed = Number(refusal.headers.get("Retry-After"));
	const seconds = Number.isInteger(parsed) && parsed > 0 ? parsed : RETRY_AFTER_S;
	return new Response(restartingHtml(seconds), {
		status: 503,
		headers: { "Content-Type": "text/html; charset=utf-8", "Retry-After": String(seconds), "Cache-Control": "no-store" },
	});
}
