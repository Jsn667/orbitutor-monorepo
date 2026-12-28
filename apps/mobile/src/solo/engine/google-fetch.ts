/**
 * The global `fetch` of the engine bundle (scripts/solo-engine/build.cjs). Only
 * Google's package uses it, because it takes no fetch of its own. The desktop's
 * page reader has a fallback to another service (r.jina.ai): it gets no network.
 */
const GOOGLE = "https://generativelanguage.googleapis.com/";
let send: typeof globalThis.fetch | null = null;

export function configureGoogle(doFetch: typeof globalThis.fetch): void {
	send = doFetch;
}

export const fetch = ((...args: Parameters<typeof globalThis.fetch>) => {
	if (!send || !String(args[0]).startsWith(GOOGLE)) throw new Error("The engine has no network.");
	return send(...args);
}) as typeof globalThis.fetch;
