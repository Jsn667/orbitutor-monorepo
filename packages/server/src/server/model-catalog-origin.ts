/**
 * Where the manual model catalog refresh (remote-model-catalog.ts) fetches
 * its provider shards (HOOKS.md, group 2).
 *
 * Default (the desktop, and the web app in production): https://pi.dev. An
 * app's test harness may install a local stand-in so its suites never reach
 * the real feed; the web app does so only in its e2e test mode.
 */
import { hook } from "../lib/hook.ts";

export const PI_DEV_ORIGIN = "https://pi.dev";

const origin = hook<string>("model-catalog-origin", PI_DEV_ORIGIN);

/** Install (or with `undefined` restore pi.dev as) the catalog origin. */
export function configureModelCatalogOrigin(value: string | undefined): void {
	origin.set(value);
}

/** The installed catalog origin (see above). */
export function modelCatalogOrigin(): string {
	return origin.get();
}
