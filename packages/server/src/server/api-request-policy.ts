/**
 * The app's API request policy (restructure stream C): who may call /api.
 * The app's Proxy enforces it on every API request; the routes that bypass
 * Proxy (the streamed plugin document route) and the routes with a stricter
 * same-origin rule (the custom endpoint editor) ask it here. The desktop
 * installs its policy at boot (apps/desktop/src/server/desktop-access.ts:
 * the per-launch desktop capability, or the browser-only Host and cross-site
 * checks). Unconfigured, every request is refused (fail closed).
 *
 * Anchored on globalThis: Next compiles route modules separately.
 */
export interface ApiRequestPolicy {
	/** Why this API request is refused, or undefined when it may proceed. */
	refusal(request: Request): string | undefined;
	/** For routes that require a same-origin browser Origin: true or false when
	 * the app identifies its own trusted client instead (the desktop window's
	 * capability), undefined to apply the Origin rule. */
	trustedClient?(request: Request): boolean | undefined;
}

const KEY = Symbol.for("orbitutor.api-request-policy");
const global = globalThis as typeof globalThis & { [KEY]?: ApiRequestPolicy };

/** Install (or, with undefined, clear) the app's API request policy. */
export function configureApiRequestPolicy(policy: ApiRequestPolicy | undefined): void {
	global[KEY] = policy;
}

/** The refusal for an API request under the app's policy, or undefined. */
export function apiRequestRefusal(request: Request): string | undefined {
	const policy = global[KEY];
	if (!policy) return "The API request policy is not configured.";
	return policy.refusal(request);
}

/** The app's trusted-client verdict for this request (see ApiRequestPolicy). */
export function apiTrustedClient(request: Request): boolean | undefined {
	return global[KEY]?.trustedClient?.(request);
}
