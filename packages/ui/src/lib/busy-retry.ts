/**
 * Hosted: a busy machine answers 503 + Retry-After (draining, full, the
 * owner busy; body "OrbiTutor is busy. Retrying…"). User decision (Wave 3):
 * client API calls retry it automatically and only surface the message when
 * the retries keep failing. App-level 503s (models not configured, an
 * extraction winding down) carry no Retry-After and are never retried.
 *
 * `installBusyRetry(window)` wraps the window's fetch once; HostedProvider
 * installs it in hosted mode only, so desktop fetch is untouched.
 */

/** Attempts per call, including the first (with Retry-After: 2, ~8 s of retries). */
export const BUSY_RETRY_ATTEMPTS = 5;
const MAX_DELAY_MS = 10_000;

type Fetch = typeof fetch;

export function isBusyResponse(response: Response): boolean {
	return response.status === 503 && response.headers.has("retry-after");
}

export function busyRetryDelayMs(response: Response): number {
	const seconds = Number(response.headers.get("retry-after"));
	return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_DELAY_MS) : 2000;
}

/** Same-origin `/api/…` calls whose body can be sent again. */
function retryable(input: RequestInfo | URL, init: RequestInit | undefined, origin: string): boolean {
	if (typeof Request !== "undefined" && input instanceof Request) {
		if (input.method !== "GET" && input.method !== "HEAD") return false;
	}
	if (typeof ReadableStream !== "undefined" && init?.body instanceof ReadableStream) return false;
	const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
	let url: URL;
	try { url = new URL(raw, origin); } catch { return false; }
	return url.origin === origin && url.pathname.startsWith("/api/");
}

const wait = (ms: number, signal?: AbortSignal | null) => new Promise<void>((resolve, reject) => {
	if (signal?.aborted) { reject(signal.reason); return; }
	const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
	const onAbort = () => { clearTimeout(timer); reject(signal!.reason); };
	signal?.addEventListener("abort", onAbort, { once: true });
});

/** `fetchImpl` with busy-503 retries for same-origin API calls. */
export function withBusyRetry(fetchImpl: Fetch, options: { origin: string; attempts?: number; sleep?: (ms: number, signal?: AbortSignal | null) => Promise<void> }): Fetch {
	const attempts = options.attempts ?? BUSY_RETRY_ATTEMPTS;
	const sleep = options.sleep ?? wait;
	return async (input, init) => {
		if (!retryable(input, init, options.origin)) return fetchImpl(input, init);
		for (let attempt = 1; ; attempt++) {
			const response = await fetchImpl(input, init);
			if (!isBusyResponse(response) || attempt >= attempts) return response;
			await response.body?.cancel().catch(() => undefined);
			await sleep(busyRetryDelayMs(response), init?.signal);
		}
	};
}

const INSTALLED = Symbol.for("orbitutor.busyRetry");

/** Wrap `target.fetch` once (idempotent). */
export function installBusyRetry(target: { fetch?: Fetch; location?: { origin?: string } }): void {
	const marked = target as unknown as Record<symbol, boolean>;
	if (marked[INSTALLED] || typeof target.fetch !== "function" || !target.location?.origin) return;
	marked[INSTALLED] = true;
	target.fetch = withBusyRetry(target.fetch.bind(target), { origin: target.location.origin });
}
