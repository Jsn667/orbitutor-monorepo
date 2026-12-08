/**
 * The hosted-mode environment variables (docs/web-app/PLAN.md, "Env";
 * documented in apps/web/.env.example). Names only, plus a reader
 * that refuses a missing value. Format checks belong to the stream that uses
 * the variable.
 */
export const HOSTED_ENV_VARS = [
	"DATABASE_URL",
	"DATABASE_MIGRATION_URL",
	"BETTER_AUTH_SECRET",
	"BETTER_AUTH_URL",
	"AUTH_PROVIDERS",
	"ORBITUTOR_STAGING_NO_LOGIN",
	"GOOGLE_CLIENT_ID",
	"GOOGLE_CLIENT_SECRET",
	"ORBITUTOR_KEK_V1",
	"ORBITUTOR_KEK_ACTIVE",
	"R2_ENDPOINT",
	"R2_BUCKET",
	"R2_ACCESS_KEY_ID",
	"R2_SECRET_ACCESS_KEY",
	"ORBITUTOR_SCRATCH_DIR",
	"LH_DATA_DIR",
	"PUPPETEER_EXECUTABLE_PATH",
	"ORBITUTOR_BLOB_DIR",
	"ORBITUTOR_KILL_TIMEOUT_S",
	"ORBITUTOR_MAX_LOADED_USERS",
	"FLY_MACHINE_ID",
	"ORBITUTOR_DEMO_CHECK_CONCURRENCY",
	"ORBITUTOR_DEMO_CHECK_PER_USER",
	"ORBITUTOR_DEMO_CHECK_TIMEOUT_MS",
	"ORBITUTOR_DEMO_CHECK_QUEUE_TIMEOUT_MS",
] as const;

/** Test-only variables; never set in production. */
export const HOSTED_TEST_ENV_VARS = ["ORBITUTOR_E2E", "MOCK_OIDC_ISSUER", "MOCK_OIDC_CLIENT_ID", "MOCK_OIDC_CLIENT_SECRET", "ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN", "ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN"] as const;

export type HostedEnvVar = (typeof HOSTED_ENV_VARS)[number] | (typeof HOSTED_TEST_ENV_VARS)[number];

/** The variable's value. Throws when it is unset or empty. */
export function requireEnv(name: HostedEnvVar): string {
	const value = process.env[name];
	if (value === undefined || value === "") throw new Error(`${name} is not set`);
	return value;
}

/** The variable's value, or undefined when it is unset or empty. */
export function optionalEnv(name: HostedEnvVar): string | undefined {
	const value = process.env[name];
	return value === undefined || value === "" ? undefined : value;
}
