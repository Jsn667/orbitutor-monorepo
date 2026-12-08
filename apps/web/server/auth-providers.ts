/**
 * The sign-in provider registry of hosted mode (docs/web-app/PLAN.md, WS1).
 * A new provider is one entry here plus its env variables; `AUTH_PROVIDERS`
 * (comma-separated ids) turns entries on. Entries map to Better Auth's
 * `socialProviders` (google, apple, facebook) or to the genericOAuth plugin
 * (kind "oidc", OpenID Connect discovery).
 *
 * `mock-oidc` is the e2e identity provider. It is refused unless
 * `ORBITUTOR_E2E=1` and the server is not production or is an e2e build
 * (test-mode.ts); `assertHostedAuthConfig` runs at boot (boot.ts) and again
 * when the auth instance is built.
 *
 * With ORBITUTOR_STAGING_NO_LOGIN=1 (no-login.ts) AUTH_PROVIDERS is not
 * read: no provider is enabled and none needs credentials.
 */

import { noLoginEnabled } from "./no-login.ts";
import { e2eBuild, testModeAllowed } from "./test-mode.ts";

export type ProviderKind = "google" | "apple" | "facebook" | "oidc";

export interface ProviderEntry {
	id: string;
	kind: ProviderKind;
	/** Button text on /sign-in (WS10 owns the visuals). */
	name: string;
	clientIdEnv: string;
	clientSecretEnv: string;
	scopes: string[];
	/** OIDC only: the env variable holding the issuer URL (discovery). */
	issuerEnv?: string;
	/** Test-only providers: allowed only in test mode (test-mode.ts). */
	testOnly?: boolean;
}

export const MOCK_OIDC_ID = "mock-oidc";

export const PROVIDER_REGISTRY: readonly ProviderEntry[] = [
	{ id: "google", kind: "google", name: "Google", clientIdEnv: "GOOGLE_CLIENT_ID", clientSecretEnv: "GOOGLE_CLIENT_SECRET", scopes: ["openid", "email", "profile"] },
	{
		id: MOCK_OIDC_ID,
		kind: "oidc",
		name: "Mock OIDC",
		clientIdEnv: "MOCK_OIDC_CLIENT_ID",
		clientSecretEnv: "MOCK_OIDC_CLIENT_SECRET",
		issuerEnv: "MOCK_OIDC_ISSUER",
		scopes: ["openid", "email", "profile"],
		testOnly: true,
	},
];

/** A provider ready for Better Auth: the registry entry plus its credentials. */
export interface EnabledProvider extends ProviderEntry {
	clientId: string;
	clientSecret: string;
	/** OIDC only. */
	issuer?: string;
}

type Env = Record<string, string | undefined>;

/** True when test-only providers may run: ORBITUTOR_E2E=1, outside
 * production or in an e2e build (test-mode.ts). `e2eBuild` is for tests. */
export function testProvidersAllowed(env: Env = process.env, build: boolean = e2eBuild()): boolean {
	return testModeAllowed(env, build);
}

function listed(env: Env): string[] {
	return (env.AUTH_PROVIDERS ?? "").split(",").map((id) => id.trim()).filter(Boolean);
}

function value(env: Env, name: string): string | undefined {
	const v = env[name];
	return v === undefined || v === "" ? undefined : v;
}

/**
 * The providers `AUTH_PROVIDERS` turns on, with their credentials. Throws on
 * an unknown id, a missing credential, or a test-only provider where it is
 * not allowed (the message names the provider and ORBITUTOR_E2E). None in
 * no-login mode.
 */
export function enabledProviders(env: Env = process.env): EnabledProvider[] {
	if (noLoginEnabled(env)) return [];
	const out: EnabledProvider[] = [];
	for (const id of new Set(listed(env))) {
		const entry = PROVIDER_REGISTRY.find((p) => p.id === id);
		if (!entry) throw new Error(`AUTH_PROVIDERS names an unknown provider: ${id}`);
		if (entry.testOnly && !testProvidersAllowed(env)) {
			throw new Error(`The ${id} provider is test-only: it needs ORBITUTOR_E2E=1 and NODE_ENV other than production (or a build:e2e build)`);
		}
		const clientId = value(env, entry.clientIdEnv);
		const clientSecret = value(env, entry.clientSecretEnv);
		if (!clientId || !clientSecret) throw new Error(`Provider ${id} needs ${entry.clientIdEnv} and ${entry.clientSecretEnv}`);
		const provider: EnabledProvider = { ...entry, clientId, clientSecret };
		if (entry.kind === "oidc") {
			const issuer = entry.issuerEnv ? value(env, entry.issuerEnv) : undefined;
			if (!issuer) throw new Error(`Provider ${id} needs ${entry.issuerEnv ?? "an issuer"}`);
			provider.issuer = issuer.replace(/\/+$/, "");
		}
		out.push(provider);
	}
	return out;
}

/** Boot check: the provider configuration is valid, or no-login mode is on
 * with its guards met (no-login.ts). Throws otherwise. */
export function assertHostedAuthConfig(env: Env = process.env): void {
	if (listed(env).includes(MOCK_OIDC_ID) && !testProvidersAllowed(env)) {
		throw new Error(`Refusing to start: AUTH_PROVIDERS includes ${MOCK_OIDC_ID}, which needs ORBITUTOR_E2E=1 and NODE_ENV other than production (or a build:e2e build)`);
	}
	if (noLoginEnabled(env)) return;
	if (enabledProviders(env).length === 0) throw new Error("AUTH_PROVIDERS enables no sign-in provider");
}

/** What /sign-in renders: id and button text only, never credentials. */
export function signInButtons(env: Env = process.env): Array<{ id: string; name: string }> {
	return enabledProviders(env).map(({ id, name }) => ({ id, name }));
}

/** Better Auth options for the enabled providers. */
export function betterAuthProviderOptions(providers: EnabledProvider[]) {
	const socialProviders: Partial<Record<Exclude<ProviderKind, "oidc">, { clientId: string; clientSecret: string; scope: string[]; disableDefaultScope: true }>> = {};
	const genericOAuth: Array<{ providerId: string; name: string; clientId: string; clientSecret: string; discoveryUrl: string; scopes: string[]; pkce: true; requireIdTokenVerification: true }> = [];
	for (const p of providers) {
		if (p.kind === "oidc") {
			genericOAuth.push({
				providerId: p.id,
				name: p.name,
				clientId: p.clientId,
				clientSecret: p.clientSecret,
				discoveryUrl: `${p.issuer}/.well-known/openid-configuration`,
				scopes: p.scopes,
				pkce: true,
				requireIdTokenVerification: true,
			});
		} else {
			// The registry's scopes are the whole list (no provider defaults added).
			socialProviders[p.kind] = { clientId: p.clientId, clientSecret: p.clientSecret, scope: p.scopes, disableDefaultScope: true };
		}
	}
	return { socialProviders, genericOAuth };
}
