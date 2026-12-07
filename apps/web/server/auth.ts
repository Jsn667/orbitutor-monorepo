/**
 * Better Auth for hosted mode (docs/web-app/PLAN.md, WS1): OAuth sign-in from
 * the provider registry, database sessions in Postgres (DATABASE_URL, the app
 * role), no cookie cache, so every authenticated request reads the session
 * row and a sign-out or expiry takes effect at once.
 *
 * Cookies: `__Secure-better-auth.*`, Secure (also on http://127.0.0.1 in
 * dev/e2e; browsers accept Secure cookies on localhost), HttpOnly,
 * SameSite=Lax, host-only. The session is rotated at sign-in: the browser's
 * previous session row is deleted when the new one is issued.
 *
 * Loaded only in hosted mode (withUser and the auth route import it lazily or
 * only run there), so the desktop never opens a Postgres pool.
 */
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { genericOAuth } from "better-auth/plugins";
import pg from "pg";
import { assertHostedAuthConfig, betterAuthProviderOptions, enabledProviders } from "./auth-providers.ts";
import { unsafeCallbackField } from "./callback-url.ts";
import { appOrigin } from "./request-guards.ts";

type Env = Record<string, string | undefined>;

/** Sign-in attempts per client IP: `max` per `window` seconds. */
export const SIGN_IN_RATE_LIMIT = { window: 10, max: 20 } as const;

/** The paths whose bodies carry redirect targets checked by `isSafeCallbackPath`. */
const SIGN_IN_PATHS = new Set(["/sign-in/social", "/link-social"]);
/** The OAuth callback paths that issue a session (social and generic OIDC). */
const CALLBACK_PATH = "/callback/:id";

function required(env: Env, name: string): string {
	const value = env[name];
	if (value === undefined || value === "") throw new Error(`${name} is not set`);
	return value;
}

export function createHostedAuth(options: { env?: Env; pool?: pg.Pool } = {}) {
	const env = options.env ?? process.env;
	assertHostedAuthConfig(env);
	const baseURL = required(env, "BETTER_AUTH_URL");
	const origin = appOrigin(env);
	if (!origin) throw new Error("BETTER_AUTH_URL is not a valid URL");
	const pool = options.pool ?? new pg.Pool({ connectionString: required(env, "DATABASE_URL") });
	const { socialProviders, genericOAuth: oidc } = betterAuthProviderOptions(enabledProviders(env));

	return betterAuth({
		baseURL,
		basePath: "/api/auth",
		secret: required(env, "BETTER_AUTH_SECRET"),
		database: pool,
		trustedOrigins: [origin],
		socialProviders,
		plugins: oidc.length ? [genericOAuth({ config: oidc })] : [],
		telemetry: { enabled: false },
		// Provider tokens are never used by the app; keep them unreadable at rest.
		account: { encryptOAuthTokens: true },
		session: {
			// PLAN decision: no cookie cache; validate the row on every request.
			cookieCache: { enabled: false },
		},
		rateLimit: {
			enabled: true,
			storage: "database",
			customRules: { "/sign-in/*": { ...SIGN_IN_RATE_LIMIT } },
		},
		advanced: {
			useSecureCookies: true,
			defaultCookieAttributes: { secure: true, httpOnly: true, sameSite: "lax", path: "/" },
			// Set by Fly's proxy (and the e2e replay router); X-Forwarded-For is ignored.
			ipAddress: { ipAddressHeaders: ["fly-client-ip"] },
		},
		hooks: {
			before: createAuthMiddleware(async (ctx) => {
				if (!SIGN_IN_PATHS.has(ctx.path)) return;
				const field = unsafeCallbackField(ctx.body as Record<string, unknown> | undefined) ?? unsafeCallbackField(ctx.query as Record<string, unknown> | undefined);
				if (field) throw new APIError("BAD_REQUEST", { message: `Invalid ${field}: only a relative path is allowed` });
			}),
			after: createAuthMiddleware(async (ctx) => {
				if (ctx.path !== CALLBACK_PATH) return;
				const issued = ctx.context.newSession;
				if (!issued) return;
				// Rotation: the browser's previous session (if any) ends here.
				const previous = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret);
				if (previous && previous !== issued.session.token) await ctx.context.internalAdapter.deleteSession(previous);
			}),
		},
	});
}

export type HostedAuth = ReturnType<typeof createHostedAuth>;

const authGlobal = globalThis as typeof globalThis & { __lhHostedAuth?: HostedAuth };

/** The process-wide auth instance, built on first use. Anchored on globalThis
 * because Next compiles route modules separately. */
export function getAuth(): HostedAuth {
	return (authGlobal.__lhHostedAuth ??= createHostedAuth());
}

/** Replace the process-wide instance (tests). */
export function setAuthForTesting(auth: HostedAuth | undefined): void {
	authGlobal.__lhHostedAuth = auth;
}

export interface HostedSession {
	userId: string;
	sessionId: string;
	user: { id: string; email: string; name: string; image?: string | null };
	/** Set-Cookie values from a session refresh, to pass on to the response. */
	setCookies: string[];
}

/** Validate the request's session against the database. Null when there is
 * none, it is forged, expired or revoked. */
export async function getSession(headers: Headers, auth: HostedAuth = getAuth()): Promise<HostedSession | null> {
	const result = await auth.api.getSession({ headers, query: { disableCookieCache: true }, returnHeaders: true });
	const found = result.response;
	if (!found) return null;
	return {
		userId: found.user.id,
		sessionId: found.session.id,
		user: { id: found.user.id, email: found.user.email, name: found.user.name, image: found.user.image },
		setCookies: result.headers.getSetCookie(),
	};
}

export const SIGN_IN_PATH = "/sign-in";

/** For server components and pages: the signed-in session, or a redirect to
 * /sign-in. */
export async function requireSession(): Promise<HostedSession> {
	// Imported here: next/headers needs Next's request scope (not in unit tests).
	const [{ headers }, { redirect }] = await Promise.all([import("next/headers"), import("next/navigation")]);
	const session = await getSession(await headers());
	if (!session) return redirect(SIGN_IN_PATH);
	return session;
}
