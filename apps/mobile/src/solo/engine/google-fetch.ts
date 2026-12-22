/**
 * The global `fetch` of the engine bundle (scripts/solo-engine/build.cjs). Only
 * Google's package uses it, because it takes no fetch of its own.
 */
let send: typeof globalThis.fetch | null = null;

export function configureGoogle(doFetch: typeof globalThis.fetch): void {
	send = doFetch;
}

export const fetch = ((...args: Parameters<typeof globalThis.fetch>) => {
	if (!send) throw new Error("The engine has no network.");
	return send(...args);
}) as typeof globalThis.fetch;
