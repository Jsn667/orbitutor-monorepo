/**
 * The hosted-mode contracts the e2e suites test against (WS13).
 *
 * Every name the product streams have not settled yet is in this one file
 * and marked ASSUMED, with the stream that owns it. When a stream lands with
 * a different name, change it here, not in the suites. Names taken from
 * docs/web-app/PLAN.md or a spike note are marked PLAN or SPIKE.
 */

/** Better Auth session cookie. ASSUMED (WS1): Better Auth's default name with
 * the `__Secure-` prefix that `useSecureCookies` adds. PLAN fixes the prefix
 * and flags (HttpOnly, Secure, SameSite=Lax). */
export const SESSION_COOKIE = process.env.E2E_SESSION_COOKIE ?? "__Secure-better-auth.session_token";

/** ASSUMED (WS1): the generic OAuth provider id of the mock IdP. */
export const MOCK_PROVIDER_ID = "mock-oidc";

/** Auth routes. ASSUMED (WS1): Better Auth's default paths under
 * `app/api/auth/[...all]` (PLAN) with the genericOAuth plugin. */
export const AUTH = {
	/** POST {provider, callbackURL} → {url} (the IdP authorize URL). */
	signIn: "/api/auth/sign-in/social",
	/** The sign-in page's form target (WS15): urlencoded provider +
	 * callbackURL, Origin-checked, 302 to the IdP. */
	signInStart: "/api/auth/sign-in/start",
	/** GET ?code&state — the IdP redirects here. */
	callback: `/api/auth/callback/${MOCK_PROVIDER_ID}`,
	signOut: "/api/auth/sign-out",
	getSession: "/api/auth/get-session",
} as const;

/** Pages. PLAN: `/sign-in` and `/chat/new`. */
export const PAGES = { signIn: "/sign-in", chatNew: "/chat/new" } as const;

/** WS3 health route (PLAN). The stack waits on it. */
export const HEALTHZ = "/api/healthz";

/** Fly replay protocol (SPIKE ws03-fly-replay.md). */
export const FLY = {
	replay: "fly-replay",
	replaySrc: "fly-replay-src",
	replayFailed: "fly-replay-failed",
	forceInstance: "fly-force-instance-id",
	/** The owner's instance id on responses (SPIKE, optional optimisation). */
	instanceHeader: "x-orbitutor-instance",
	/** Replayed bodies over this size get a 502 (SPIKE: Fly docs say 1 MB). */
	maxReplayBodyBytes: 1024 * 1024,
	/** Replays per request before the proxy gives up (SPIKE). */
	maxReplays: 10,
	/** Lease TTL; a takeover must happen within it (PLAN). */
	leaseTtlMs: 30_000,
	/** SSE keepalive comment interval (SPIKE). */
	ssePingMs: 15_000,
} as const;

/** Environment for one hosted instance. Names from PLAN's Env line, except
 * the ASSUMED ones. */
export interface HostedEnvInput {
	machineId: string;
	databaseUrl: string;
	migrationUrl: string;
	publicUrl: string;
	issuer: string;
	scratchDir: string;
	dataDir: string;
	/** The filesystem blob driver's root, shared by every instance (stands in
	 * for R2: a user handed to another machine must find their objects). */
	blobDir: string;
	modelBaseUrl: string;
}

/** Seconds a SIGTERM drain may take on the e2e instances (fly.toml has 300;
 * shorter here so a stuck drain fails the run instead of hanging it). */
export const E2E_KILL_TIMEOUT_S = 60;

export const BETTER_AUTH_SECRET = "e2e-better-auth-secret-0123456789abcdef0123456789abcdef";
/** 32 random-looking bytes, base64. ASSUMED (WS4): KEK env value is base64. */
export const KEK_V1 = Buffer.from("e2e-kek-v1-0123456789abcdef01234").toString("base64");
export const MOCK_CLIENT_ID = "orbitutor-e2e";
export const MOCK_CLIENT_SECRET = "orbitutor-e2e-secret";

export function hostedEnv(input: HostedEnvInput): Record<string, string> {
	return {
		ORBITUTOR_HOSTED: "1",
		ORBITUTOR_E2E: "1",
		FLY_MACHINE_ID: input.machineId,
		DATABASE_URL: input.databaseUrl,
		DATABASE_MIGRATION_URL: input.migrationUrl,
		BETTER_AUTH_SECRET,
		BETTER_AUTH_URL: input.publicUrl,
		AUTH_PROVIDERS: MOCK_PROVIDER_ID,
		MOCK_OIDC_ISSUER: input.issuer,
		// ASSUMED (WS1): the registry's clientIdEnv/clientSecretEnv for mock-oidc.
		MOCK_OIDC_CLIENT_ID: MOCK_CLIENT_ID,
		MOCK_OIDC_CLIENT_SECRET: MOCK_CLIENT_SECRET,
		ORBITUTOR_KEK_V1: KEK_V1,
		ORBITUTOR_KEK_ACTIVE: "1",
		ORBITUTOR_SCRATCH_DIR: input.scratchDir,
		LH_DATA_DIR: input.dataDir,
		ORBITUTOR_BLOB_DIR: input.blobDir,
		// The SIGTERM drain (src/server/hosted/shutdown.ts) needs Next not to
		// exit first, and `next dev` SIGKILLs its server 100 ms after SIGTERM
		// unless told to wait (scripts/dev-hosted.mjs sets the same two).
		NEXT_MANUAL_SIG_HANDLE: "1",
		NEXT_EXIT_TIMEOUT_MS: String(E2E_KILL_TIMEOUT_S * 1000),
		ORBITUTOR_KILL_TIMEOUT_S: String(E2E_KILL_TIMEOUT_S),
		// ASSUMED (WS4): hosted mode refuses loopback custom endpoints; the
		// fake model is on 127.0.0.1, so e2e needs one allowed origin that is
		// honoured only with ORBITUTOR_E2E=1 and NODE_ENV !== "production".
		ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN: new URL(input.modelBaseUrl).origin,
		// ASSUMED (WS0/WS12): two `next dev` processes need separate dist
		// dirs, because `next dev` locks `<distDir>/dev`. next.config.ts must
		// read this variable (default ".next").
		// The dirs live under the workspace's node_modules (Next allows a distDir
		// anywhere inside the workspace root): inside apps/desktop each dev
		// server's file watcher sees the other's build output and both keep
		// rebuilding, which sends open pages into an HMR reload loop.
		ORBITUTOR_NEXT_DIST_DIR: `../../node_modules/.cache/orbitutor-e2e/${input.machineId}`,
	};
}

/** ASSUMED (WS0): the migration runner command (PLAN names only
 * `db/migrations/`). Run with DATABASE_MIGRATION_URL set. */
export const MIGRATE_COMMAND = ["npm", "run", "hosted:migrate", "-w", "orbitutor"] as const;

/** Postgres roles the launcher creates. PLAN: migrations run as the owner
 * role; the app role lacks BYPASSRLS. ASSUMED (WS0): role names, and that
 * migrations grant the app role its table privileges. */
export const PG_ROLES = { owner: "orbitutor_owner", app: "orbitutor_app", database: "orbitutor" } as const;

/** The BYOK key a test user pastes for the fake model (WS4 secrets test). */
export const BYOK_KEY_ID = "OPENAI_API_KEY";

/** Performance budgets (PLAN, WS13 table). Milliseconds, p95. */
export const BUDGETS = {
	signInToChatInteractive: 1500,
	chatNewTtfb: 300,
	userDataLoadOnClaim: 300,
	firstToken: 500,
	authedApi: 100,
} as const;

/** The sign-in page's mock IdP button. ASSUMED (WS1/WS10): each provider
 * button carries `data-provider="<id>"`. */
export const SIGN_IN_BUTTON = `[data-provider="${MOCK_PROVIDER_ID}"]`;

/** The /chat/new composer, focused on arrival (PLAN WS10). ASSUMED: the
 * composer is the page's only textbox role element with focus. */
export const COMPOSER = "textarea:focus, [contenteditable=true]:focus";

/** Better Auth tables (PLAN schema) and their columns. ASSUMED (WS1): the
 * Postgres adapter keeps Better Auth's camelCase column names. */
export const AUTH_TABLES = { session: '"session"', sessionToken: '"token"', sessionExpires: '"expiresAt"', sessionUser: '"userId"', user: '"user"', userEmail: "email" } as const;

/** ASSUMED (WS3): the owner reports the user-data load span on the request
 * that claimed the lease as `Server-Timing: user-load;dur=<ms>`. */
export const USER_LOAD_TIMING = "user-load";

/** Presign route (PLAN WS6): {uploadId, url, key, headers}; finalize body
 * {uploadId}. The URL is S3-shaped (X-Amz-* query) for both R2/MinIO and
 * the local filesystem driver. */
export const UPLOADS = { presign: "/api/uploads/presign", finalize: "/api/uploads/finalize" } as const;
