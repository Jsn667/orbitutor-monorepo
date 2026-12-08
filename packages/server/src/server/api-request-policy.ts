import { hook } from "#server/lib/hook.ts";

/**
 * The app's API request policy (HOOKS.md, group 8): who may call /api. The
 * app's Proxy enforces it on every API request; the streamed plugin document
 * route, which bypasses Proxy, asks it here. The desktop installs its policy
 * at boot (apps/desktop/src/server/desktop-access.ts: the per-launch window
 * capability, or the browser-only Host and cross-site checks). The policy
 * lives in the app; without one every request is refused (fail closed).
 */
type Env = Record<string, string | undefined>;
type Refusal = (request: Request, env: Env) => string | undefined;
type TrustedClient = (request: Request, env: Env) => boolean | undefined;

const policy = hook<Refusal>("api-request-policy", () => "The API request policy is not configured.");
const trusted = hook<TrustedClient>("api-trusted-client", () => undefined);

/** Install (or with `undefined` remove) the app's API request policy. */
export function configureApiRequestPolicy(refusal: Refusal | undefined): void {
	policy.set(refusal);
}

/** The refusal for an API request under the app's policy, or undefined. */
export function apiRequestRefusal(request: Request, env: Env = process.env): string | undefined {
	return policy.get()(request, env);
}

/** Install (or remove) the app's trusted-client check for the routes with a
 * same-origin rule (the custom endpoint editor): true or false when the app
 * identifies its own client (the desktop window's capability), undefined to
 * apply the Origin rule. Default: always undefined. */
export function configureApiTrustedClient(check: TrustedClient | undefined): void {
	trusted.set(check);
}

/** The app's trusted-client verdict for this request (see configureApiTrustedClient). */
export function apiTrustedClient(request: Request, env: Env = process.env): boolean | undefined {
	return trusted.get()(request, env);
}
