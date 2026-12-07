/**
 * How requests to user-supplied model endpoints are sent (HOOKS.md,
 * group 2): the custom endpoint's model streams and its `/models` discovery.
 *
 * Default (the desktop): no forced fetch. The provider is built without a
 * `fetch` option and discovery uses the global `fetch`. An app serving many
 * users installs an address-checked (SSRF-safe) fetch instead.
 */
import type { FetchFunction } from "@earendil-works/pi-ai";
import { hook } from "../lib/hook.ts";

export interface ModelFetchPolicy {
	/** The fetch forced on every custom-endpoint request, or undefined for
	 *  the default (no forced fetch; the global `fetch` for discovery). */
	fetch(): FetchFunction | undefined;
	/** Whether `error` is that fetch refusing the address: discovery then
	 *  fails fatally (typed model ids cannot bypass it). */
	refused(error: unknown): boolean;
}

export const desktopModelFetch: ModelFetchPolicy = { fetch: () => undefined, refused: () => false };

const policy = hook<ModelFetchPolicy>("model-fetch", desktopModelFetch);

/** Install (or with `undefined` remove) the app's model fetch policy. */
export function configureModelFetch(value: ModelFetchPolicy | undefined): void {
	policy.set(value);
}

/** The installed policy (see ModelFetchPolicy). */
export function modelFetchPolicy(): ModelFetchPolicy {
	return policy.get();
}
