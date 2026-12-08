/**
 * Mock OpenID Connect provider (oauth2-mock-server), never real Google: the
 * local sign-in of `npm run dev:web` and `dev-idp`, and the e2e harness's. Its `/authorize` redirects at once with a code, so a sign-in needs
 * no IdP UI. Which user the code belongs to is set before the flow with
 * `nextUser(...)`; the token, id_token and userinfo then carry that user.
 *
 * Stricter than the library, to behave like a real IdP:
 *   - a code is single-use (a replay gets `invalid_grant`);
 *   - PKCE is enforced: a code issued with a `code_challenge` is exchanged
 *     only with the matching `code_verifier` (S256 or plain), so a code
 *     injected into another browser's flow fails at the token endpoint;
 *   - the authorize request is recorded, so tests can check state + PKCE.
 */
import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";
import { OAuth2Server } from "oauth2-mock-server";

/** The OAuth client the app signs in with (MOCK_OIDC_CLIENT_ID/_SECRET). */
export const MOCK_CLIENT_ID = "orbitutor-e2e";
export const MOCK_CLIENT_SECRET = "orbitutor-e2e-secret";

export interface MockUser {
	sub: string;
	email: string;
	name: string;
	email_verified?: boolean;
}

export const USER_A: MockUser = { sub: "e2e-user-a", email: "alice@e2e.orbitutor.test", name: "Alice E2E", email_verified: true };
export const USER_B: MockUser = { sub: "e2e-user-b", email: "bob@e2e.orbitutor.test", name: "Bob E2E", email_verified: true };

export interface AuthorizeRecord {
	url: URL;
	code: string;
	user: MockUser;
}

export interface MockOidc {
	issuer: string;
	/** The user the next authorization code is issued for. */
	nextUser(user: MockUser): void;
	/** The user an authorize request with this `state` is issued for (wins
	 * over `nextUser`), so concurrent sign-ins never depend on ordering. */
	userForState(state: string, user: MockUser): void;
	/** Every authorize request, oldest first. */
	authorizations: AuthorizeRecord[];
	/** Codes exchanged at /token, with the outcome. */
	exchanges: Array<{ code: string; ok: boolean; reason?: string }>;
	/** Mint an id_token for a user directly (for negative tests). */
	idTokenFor(user: MockUser, extra?: Record<string, unknown>): Promise<string>;
	stop(): Promise<void>;
}

function bearer(req: IncomingMessage): string | undefined {
	const header = req.headers.authorization;
	return header?.startsWith("Bearer ") ? header.slice(7) : undefined;
}

export async function startMockOidc(options: { users?: MockUser[]; host?: string; port?: number } = {}): Promise<MockOidc> {
	const server = new OAuth2Server();
	await server.issuer.keys.generate("RS256");
	let pending: MockUser = options.users?.[0] ?? USER_A;
	const authorizations: AuthorizeRecord[] = [];
	const exchanges: Array<{ code: string; ok: boolean; reason?: string }> = [];
	const codeChallenge = new Map<string, { challenge: string; method: string }>();
	const codeUser = new Map<string, MockUser>();
	const usedCodes = new Set<string>();
	const tokenUser = new Map<string, MockUser>();
	const stateUser = new Map<string, MockUser>();
	const claims = (user: MockUser) => ({ sub: user.sub, email: user.email, name: user.name, email_verified: user.email_verified ?? true });

	server.service.on("beforeAuthorizeRedirect", (redirect: { url: URL }, req: IncomingMessage) => {
		const code = redirect.url.searchParams.get("code") ?? "";
		const url = new URL(req.url ?? "/", server.issuer.url);
		const user = stateUser.get(url.searchParams.get("state") ?? "") ?? pending;
		codeUser.set(code, user);
		const challenge = url.searchParams.get("code_challenge");
		if (challenge) codeChallenge.set(code, { challenge, method: url.searchParams.get("code_challenge_method") ?? "plain" });
		authorizations.push({ url, code, user });
	});
	server.service.on("beforeTokenSigning", (token: { payload: Record<string, unknown> }, req: { body: { code?: string; grant_type: string } }) => {
		if (req.body.grant_type !== "authorization_code") return;
		const user = codeUser.get(req.body.code ?? "");
		if (user) Object.assign(token.payload, claims(user), { aud: MOCK_CLIENT_ID });
	});
	server.service.on("beforeResponse", (response: { statusCode: number; body: Record<string, unknown> | "" }, req: { body: { code?: string; grant_type: string; code_verifier?: string } }) => {
		if (req.body.grant_type !== "authorization_code") return;
		const code = req.body.code ?? "";
		const user = codeUser.get(code);
		if (!user || usedCodes.has(code)) {
			exchanges.push({ code, ok: false, reason: "unknown-or-used" });
			response.statusCode = 400;
			response.body = { error: "invalid_grant", error_description: "code unknown or already used" };
			return;
		}
		const pkce = codeChallenge.get(code);
		if (pkce) {
			const verifier = req.body.code_verifier ?? "";
			const derived = pkce.method === "S256" ? crypto.createHash("sha256").update(verifier).digest("base64url") : verifier;
			if (!verifier || derived !== pkce.challenge) {
				usedCodes.add(code);
				exchanges.push({ code, ok: false, reason: "pkce" });
				response.statusCode = 400;
				response.body = { error: "invalid_grant", error_description: "PKCE verification failed" };
				return;
			}
		}
		usedCodes.add(code);
		exchanges.push({ code, ok: true });
		if (response.body && typeof response.body.access_token === "string") tokenUser.set(response.body.access_token, user);
	});
	server.service.on("beforeUserinfo", (response: { statusCode: number; body: Record<string, unknown> | "" }, req: IncomingMessage) => {
		const user = tokenUser.get(bearer(req) ?? "");
		if (!user) {
			response.statusCode = 401;
			response.body = { error: "invalid_token" };
			return;
		}
		response.body = claims(user);
	});

	const host = options.host ?? "127.0.0.1";
	await server.start(options.port ?? 0, host);
	// The library names the issuer "localhost"; pin it to the bound address
	// so `iss` and every endpoint are deterministic for the app.
	server.issuer.url = `http://${host}:${server.address().port}`;
	const issuer = server.issuer.url;
	return {
		issuer,
		nextUser: (user) => {
			pending = user;
		},
		userForState: (state, user) => {
			stateUser.set(state, user);
		},
		authorizations,
		exchanges,
		idTokenFor: (user, extra = {}) =>
			server.issuer.buildToken({
				scopesOrTransform: (_header, payload) => {
					Object.assign(payload, claims(user), { aud: MOCK_CLIENT_ID }, extra);
				},
			}),
		stop: () => server.stop(),
	};
}
