/**
 * The manual model catalog refresh (POST /api/models) fetches its shards from
 * pi.dev (@orbitutor/server/server/model-catalog-origin.ts). E2E only: in
 * test mode (`ORBITUTOR_E2E=1`, outside production or in an e2e build:
 * test-mode.ts), `ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN` names the e2e stack's
 * fake pi.dev, so the suites never depend on the real feed. hooks.ts
 * installs it; in a normal production build it is always undefined and the
 * refresh keeps pi.dev.
 *
 * Pure: no `node:` import (hooks.ts loads it at boot).
 */
import { testModeAllowed } from "./test-mode.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** The e2e catalog origin, or undefined (always undefined in a normal
 * production build, and for anything but an http(s) URL). */
export function e2eModelCatalogOrigin(env: Env = process.env): string | undefined {
	if (!testModeAllowed(env)) return undefined;
	const raw = env.ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN;
	if (!raw) return undefined;
	try {
		const url = new URL(raw);
		return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
	} catch {
		return undefined;
	}
}
