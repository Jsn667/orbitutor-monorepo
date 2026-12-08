/**
 * Staging without sign-in: `ORBITUTOR_STAGING_NO_LOGIN=1` serves every
 * request as one fixed staging user, with no sign-in page in the way
 * (docs/web-app/DEPLOY.md, "Staging without sign-in"). For the private,
 * proxy-only staging app (fly.staging.toml) while no OAuth client exists.
 *
 * - On: AUTH_PROVIDERS is not read (no provider, no client id or secret);
 *   auth.ts `getSession` answers with the staging user's session for every
 *   request, so withUser, the pages and proxy.ts take the same per-user path
 *   (lease, user data, RLS) as a signed-in user. The user is a real row of
 *   Better Auth's "user" table, found by its email and created when missing.
 * - Guards (fail closed): the value must be exactly "1"; BETTER_AUTH_URL
 *   must be a loopback origin (localhost, 127.0.0.1, [::1]), so the server
 *   refuses to boot with it on behind a public origin such as
 *   https://app.orbitutor.com; and a request's Host must be that origin's
 *   host (a DNS-rebinding page on the owner's machine, or a request reaching
 *   staging under any other name, gets 403).
 * - Off (unset or empty): nothing here applies.
 *
 * Pure: no `node:` import and no Better Auth, so proxy.ts may import it.
 */
type Env = Readonly<Record<string, string | undefined>>;

export const NO_LOGIN_ENV = "ORBITUTOR_STAGING_NO_LOGIN";

/** The staging user's Better Auth row (its id is generated on creation). */
export const NO_LOGIN_USER = { email: "staging@orbitutor.invalid", name: "Staging" } as const;
/** The session id of the staging user's requests: there is no session row. */
export const NO_LOGIN_SESSION_ID = "staging-no-login";

export const NO_LOGIN_HOST_REFUSAL = "This staging server only answers on its BETTER_AUTH_URL host.";

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** True when `url` is an http(s) URL on a loopback host. */
export function isLoopbackOrigin(url: string | undefined): boolean {
	if (!url) return false;
	try {
		const parsed = new URL(url);
		return (parsed.protocol === "http:" || parsed.protocol === "https:") && LOOPBACK_HOSTNAMES.has(parsed.hostname);
	} catch {
		return false;
	}
}

/**
 * Whether no-login mode is on. Throws when the variable has any value other
 * than "1" or empty, or when it is on and BETTER_AUTH_URL is not a loopback
 * origin: every caller (boot, auth, proxy) then fails closed.
 */
export function noLoginEnabled(env: Env = process.env): boolean {
	const value = env[NO_LOGIN_ENV];
	if (value === undefined || value === "") return false;
	if (value !== "1") throw new Error(`Refusing to start: ${NO_LOGIN_ENV} must be 1 or unset (got ${JSON.stringify(value)})`);
	if (!isLoopbackOrigin(env.BETTER_AUTH_URL)) {
		throw new Error(`Refusing to start: ${NO_LOGIN_ENV}=1 needs BETTER_AUTH_URL on a loopback origin (localhost, 127.0.0.1 or [::1]); it is for the private, proxy-only staging app`);
	}
	return true;
}

/** In no-login mode, the refusal for a request whose Host is not
 * BETTER_AUTH_URL's host; undefined otherwise (also when the mode is off). */
export function noLoginHostRefusal(headers: Headers, env: Env = process.env): string | undefined {
	if (!noLoginEnabled(env)) return;
	const expected = new URL(env.BETTER_AUTH_URL!).host.toLowerCase();
	const host = headers.get("host")?.trim().toLowerCase();
	if (host !== expected) return NO_LOGIN_HOST_REFUSAL;
}
