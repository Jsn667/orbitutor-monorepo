/**
 * Cheap request checks shared by proxy.ts and withUser in hosted mode. No
 * database and no Better Auth import, so the proxy stays light.
 */

/** Better Auth's session cookie with `useSecureCookies` (auth.ts). */
export const SESSION_COOKIE_NAME = "__Secure-better-auth.session_token";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function isMutatingMethod(method: string): boolean {
	return !READ_METHODS.has(method.toUpperCase());
}

/** Optimistic check: the request carries a non-empty session cookie. The
 * session itself is validated by withUser / requireSession. */
export function hasSessionCookie(headers: Headers): boolean {
	const header = headers.get("cookie");
	if (!header) return false;
	for (const part of header.split(";")) {
		const eq = part.indexOf("=");
		if (eq === -1) continue;
		if (part.slice(0, eq).trim() === SESSION_COOKIE_NAME && part.slice(eq + 1).trim() !== "") return true;
	}
	return false;
}

/** The app's public origin (BETTER_AUTH_URL), or undefined when unset or invalid. */
export function appOrigin(env: Record<string, string | undefined> = process.env): string | undefined {
	try {
		return env.BETTER_AUTH_URL ? new URL(env.BETTER_AUTH_URL).origin : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Hosted CSRF gate for mutating requests: `Origin` must equal the app's
 * origin (a missing or `null` Origin is refused), and `Sec-Fetch-Site`, when
 * sent, must be `same-origin`. Returns the refusal, if any.
 */
export function hostedCsrfRefusal(request: Request, env: Record<string, string | undefined> = process.env): string | undefined {
	if (!isMutatingMethod(request.method)) return;
	const expected = appOrigin(env);
	const origin = request.headers.get("origin");
	const site = request.headers.get("sec-fetch-site");
	if (!expected || origin !== expected || (site !== null && site !== "same-origin")) {
		return "Cross-site requests to the OrbiTutor API are not allowed.";
	}
}
