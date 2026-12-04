/**
 * "Continue with ChatGPT" on the phone (issue 16): the learner's ChatGPT plan
 * pays for the replies, with no API key and no computer.
 *
 * The rules are OpenAI's for open-source apps
 * (https://developers.openai.com/siwc/token-sharing-open-source) and the same
 * as in the desktop app (fork electron/chatgpt.cjs):
 * - a new state, nonce and PKCE verifier for each attempt;
 * - the return address is http://127.0.0.1:<port>/auth/callback;
 * - the ID token's signature, issuer, audience, time and nonce are checked;
 * - refreshes run one at a time, and the new tokens are saved before use.
 *
 * This file has no React and no native code. chatgpt-native.ts gives it the
 * phone's parts; the tests give it fakes.
 */
import { sha256 } from "@noble/hashes/sha2";
import { utf8ToBytes } from "@noble/hashes/utils";

import { UserFacingError, userMessage } from "./user-error";

export const ISSUER = "https://auth.openai.com";
export const API = "https://api.openai.com/v1";
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const JWKS = `${ISSUER}/.well-known/jwks.json`;
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
export const PLAN_SCOPES = ["offline_access", "resource.invoke", "chatgpt.tokens.use.direct"];
const SCOPES = ["openid", "profile", "email", ...PLAN_SCOPES];
const NEW_CLIENT = "dynamic_agent_client";
const CALLBACK_PATH = "/auth/callback";
/** The refresh starts this long before the access token ends. */
const EARLY_MS = 60_000;
/** The sheet can close a moment before the return address reaches JS. */
const GRACE_MS = 1_000;

const TEXT = {
	cancelled: userMessage("The ChatGPT sign-in was cancelled."),
	declined: userMessage(
		"ChatGPT did not get your permission. To use your plan, continue with ChatGPT again and allow it.",
	),
	plan: userMessage(
		"ChatGPT did not allow OrbiTutor to use your plan. Continue with ChatGPT again and allow plan use.",
	),
	network: userMessage(
		"The phone could not reach ChatGPT. Check your internet connection, and then try again.",
	),
	identity: userMessage("The phone could not check the ChatGPT sign-in. Try again."),
	otherAccount: userMessage(
		"This is a different ChatGPT account. Forget the saved account first, and then try again.",
	),
	expired: userMessage("Your ChatGPT sign-in ended. Continue with ChatGPT again."),
	storage: userMessage("The phone could not save the ChatGPT sign-in. Try again."),
	listener: userMessage("The phone could not start the ChatGPT sign-in. Try again."),
	pasted: userMessage(
		"This is not the address of this sign-in. Copy the full address from Safari, and then paste it again.",
	),
	limit: userMessage("You reached the usage limit of your ChatGPT plan. Try again later."),
	notAllowed: userMessage("Your ChatGPT account does not allow OrbiTutor to use its plan."),
	unavailable: userMessage("ChatGPT is not available now. Try again later."),
	incomplete: userMessage("The reply from ChatGPT stopped early. Try again."),
	noModel: userMessage("Your ChatGPT account has no model that OrbiTutor can use."),
	request: userMessage("ChatGPT did not accept the request. Try again."),
};
export type ChatGPTErrorCode = keyof typeof TEXT;

export class ChatGPTError extends UserFacingError {
	constructor(readonly code: ChatGPTErrorCode) {
		super(TEXT[code]);
		this.name = "ChatGPTError";
	}
}

export interface Tokens {
	accessToken: string;
	refreshToken: string;
	idToken: string;
	scopes: string[];
	expiresAt: number;
}
export interface Account {
	clientId: string;
	subject: string;
	email?: string;
	tokens?: Tokens;
}
export interface SavedState {
	version: 1;
	hostId: string;
	account: Account | null;
}

export interface ChatGPTDeps {
	fetch: typeof fetch;
	now(): number;
	randomBytes(count: number): Uint8Array;
	randomUUID(): string;
	load(): Promise<SavedState | null>;
	save(state: SavedState): Promise<void>;
	/** Starts the return address. It calls `onCallback` with the full address. */
	listen(state: string, onCallback: (url: string) => void): Promise<number>;
	stopListening(): void;
	/** Opens the sign-in page over the app. It ends when the page closes. */
	openSheet(url: string): Promise<void>;
	closeSheet(): void;
	/** Opens the sign-in page in Safari. */
	openSafari(url: string): Promise<void>;
	/** RS256. All values except `signed` are standard base64. */
	verify(signed: string, signature: string, modulus: string, exponent: string): boolean;
}

export type Browser = "sheet" | "safari";

export function base64Url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}
function base64(url: string): string {
	const text = url.replace(/-/g, "+").replace(/_/g, "/");
	return text + "=".repeat((4 - (text.length % 4)) % 4);
}
function jwtPart(part: string): Record<string, unknown> {
	const bytes = Uint8Array.from(atob(base64(part)), (c) => c.charCodeAt(0));
	return JSON.parse(new TextDecoder().decode(bytes));
}
const form = (fields: Record<string, string>) => ({
	method: "POST",
	headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
	body: new URLSearchParams(fields).toString(),
});
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** OpenAI's codes for a refresh token that will never work again. */
const DEAD_TOKEN = new Set([
	"invalid_grant",
	"invalid_refresh_token",
	"token_expired",
	"refresh_token_expired",
	"refresh_token_invalidated",
	"refresh_token_reused",
]);

export class ChatGPTAuth {
	private state: SavedState | null = null;
	private attempt: { state: string; finish: (url: string) => void; cancel: () => void } | null =
		null;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(private readonly deps: ChatGPTDeps) {}

	async account(): Promise<Account | null> {
		return (await this.ready()).account;
	}

	/** Signs in, checks the result and saves it. The old sign-in stays until then. */
	async signIn(browser: Browser = "sheet"): Promise<Account> {
		const saved = await this.ready();
		this.cancel();
		const random = () => base64Url(this.deps.randomBytes(32));
		const [verifier, nonce, state] = [random(), random(), random()];

		let finish!: (url: string) => void;
		let cancel!: () => void;
		const callback = new Promise<string>((resolve, reject) => {
			finish = resolve;
			cancel = () => reject(new ChatGPTError("cancelled"));
		});
		callback.catch(() => {}); // A cancel before the first await is not an unhandled error.
		const attempt = { state, finish, cancel };
		this.attempt = attempt;
		try {
			const port = await this.deps.listen(state, finish).catch(() => {
				throw new ChatGPTError("listener");
			});
			if (this.attempt !== attempt) throw new ChatGPTError("cancelled");
			const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
			const old = saved.account;
			const url = `${AUTHORIZE}?${new URLSearchParams({
				client_id: old?.clientId ?? NEW_CLIENT,
				...(old ? {} : { agent_name_hint: "OrbiTutor" }),
				ext_agent_host_id: saved.hostId,
				...(old?.tokens ? { id_token_hint: old.tokens.idToken } : {}),
				...(old?.tokens && old.email ? { login_hint: old.email } : {}),
				response_type: "code",
				redirect_uri: redirectUri,
				scope: SCOPES.join(" "),
				resource: API,
				state,
				nonce,
				code_challenge_method: "S256",
				code_challenge: base64Url(sha256(utf8ToBytes(verifier))),
			}).toString()}`;
			if (browser === "safari") await this.deps.openSafari(url);
			else {
				void this.deps.openSheet(url).then(
					() => setTimeout(cancel, GRACE_MS),
					() => cancel(),
				);
			}
			const params = new URL(await callback).searchParams;
			if (params.get("error"))
				throw new ChatGPTError(params.get("error") === "access_denied" ? "declined" : "identity");
			const code = params.get("code");
			const clientId = params.get("client_id") ?? old?.clientId;
			if (!code || !clientId || clientId === NEW_CLIENT) throw new ChatGPTError("identity");
			if (old && clientId !== old.clientId) throw new ChatGPTError("identity");

			const body = await this.grant({
				grant_type: "authorization_code",
				client_id: clientId,
				code,
				code_verifier: verifier,
				redirect_uri: redirectUri,
			}).catch((e: unknown) => {
				// A refused code is not an ended sign-in.
				throw e instanceof ChatGPTError && e.code === "expired" ? new ChatGPTError("identity") : e;
			});
			const who = await this.identity(body.id_token, clientId, nonce);
			if (old && old.subject !== who.subject) throw new ChatGPTError("otherAccount");
			const account = { clientId, ...who, tokens: this.tokens(body) };
			if (this.attempt !== attempt) throw new ChatGPTError("cancelled");
			await this.serial(() => this.write(account));
			return account;
		} finally {
			if (this.attempt === attempt) {
				this.attempt = null;
				this.deps.stopListening();
			}
		}
	}

	/** The fallback: the learner pastes the last address from Safari. */
	paste(address: string): void {
		try {
			const url = new URL(address.trim());
			if (
				this.attempt &&
				url.protocol === "http:" &&
				url.hostname === "127.0.0.1" &&
				url.pathname === CALLBACK_PATH &&
				url.searchParams.get("state") === this.attempt.state
			)
				return this.attempt.finish(url.toString());
		} catch {
			/* not an address */
		}
		throw new ChatGPTError("pasted");
	}

	cancel(): void {
		if (!this.attempt) return;
		this.attempt.cancel();
		this.attempt = null;
		this.deps.stopListening();
		this.deps.closeSheet();
	}

	/** A token that works now. `force` gets a new one first (the refresh test). */
	accessToken(force = false): Promise<string> {
		return this.serial(async () => {
			const account = (await this.ready()).account;
			if (!account?.tokens) throw new ChatGPTError("expired");
			if (!force && account.tokens.expiresAt > this.deps.now() + EARLY_MS)
				return account.tokens.accessToken;
			let body: Record<string, unknown>;
			try {
				body = await this.grant({
					grant_type: "refresh_token",
					client_id: account.clientId,
					refresh_token: account.tokens.refreshToken,
				});
			} catch (e) {
				if (e instanceof ChatGPTError && e.code === "expired")
					await this.write({ ...account, tokens: undefined });
				throw e;
			}
			const tokens = this.tokens(body, account.tokens);
			// Save first: the old refresh token does not work anymore.
			await this.write({ ...account, tokens });
			if (body.id_token !== undefined) {
				try {
					const who = await this.identity(body.id_token, account.clientId);
					if (who.subject !== account.subject) throw new ChatGPTError("identity");
				} catch (e) {
					await this.write({ ...account, tokens: undefined });
					throw e;
				}
			}
			return tokens.accessToken;
		});
	}

	/**
	 * Ends the sign-in. The phone keeps the registration, so that the next
	 * sign-in does not make a second OrbiTutor entry in ChatGPT's settings.
	 * `forget` removes the registration too, for another account.
	 * Gives false when OpenAI did not confirm the end.
	 */
	signOut(forget = false): Promise<boolean> {
		this.cancel();
		return this.serial(async () => {
			const account = (await this.ready()).account;
			if (!account) return true;
			const confirmed = account.tokens ? await this.revoke(account, account.tokens) : true;
			await this.write(forget ? null : { ...account, tokens: undefined });
			return confirmed;
		});
	}

	private async ready(): Promise<SavedState> {
		if (this.state) return this.state;
		try {
			this.state = await this.deps.load();
		} catch {
			throw new ChatGPTError("storage");
		}
		// The host ID stays the same for this phone.
		if (!this.state) await this.store(`urn:uuid:${this.deps.randomUUID()}`, null);
		return this.state!;
	}

	private async store(hostId: string, account: Account | null) {
		const next: SavedState = { version: 1, hostId, account };
		try {
			await this.deps.save(next);
		} catch {
			throw new ChatGPTError("storage");
		}
		this.state = next;
	}

	private write = (account: Account | null) => this.store(this.state!.hostId, account);

	private serial<T>(run: () => Promise<T>): Promise<T> {
		const next = this.queue.then(run, run);
		this.queue = next.catch(() => {});
		return next;
	}

	private async grant(fields: Record<string, string>): Promise<Record<string, unknown>> {
		let response: Response;
		try {
			response = await this.deps.fetch(TOKEN, form({ ...fields, resource: API }));
		} catch {
			throw new ChatGPTError("network");
		}
		const body = await response.json().catch(() => null);
		if (response.ok && body) return body;
		const code = typeof body?.error === "string" ? body.error : body?.error?.code;
		if (DEAD_TOKEN.has(code)) throw new ChatGPTError("expired");
		throw new ChatGPTError(response.status >= 500 ? "unavailable" : "identity");
	}

	private tokens(body: Record<string, unknown>, old?: Tokens): Tokens {
		const scopes = text(body.scope) ? body.scope.split(/\s+/) : (old?.scopes ?? []);
		if (!PLAN_SCOPES.every((s) => scopes.includes(s))) throw new ChatGPTError("plan");
		const refreshToken = body.refresh_token ?? old?.refreshToken;
		const idToken = body.id_token ?? old?.idToken;
		const seconds = body.expires_in;
		if (!text(body.access_token) || !text(refreshToken) || !text(idToken))
			throw new ChatGPTError("identity");
		if (typeof seconds !== "number" || !(seconds > 0)) throw new ChatGPTError("identity");
		const expiresAt = this.deps.now() + seconds * 1000;
		return { accessToken: body.access_token, refreshToken, idToken, scopes, expiresAt };
	}

	/** Checks the ID token. Without a nonce, it is the token of a refresh. */
	private async identity(
		idToken: unknown,
		clientId: string,
		nonce?: string,
	): Promise<{ subject: string; email?: string }> {
		let keys: Record<string, string>[];
		try {
			const response = await this.deps.fetch(JWKS);
			keys = (await response.json()).keys;
		} catch {
			throw new ChatGPTError("network");
		}
		try {
			const [head, payload, signature, ...rest] = (idToken as string).split(".");
			const header = jwtPart(head!);
			const key = keys.find((k) => k.kid === header.kid && k.kty === "RSA");
			const signed = `${head}.${payload}`;
			const claims = jwtPart(payload!);
			const audience = [claims.aud].flat();
			const now = this.deps.now() / 1000;
			const good =
				rest.length === 0 &&
				header.alg === "RS256" &&
				!!key &&
				this.deps.verify(signed, base64(signature!), base64(key.n!), base64(key.e!)) &&
				claims.iss === ISSUER &&
				audience.includes(clientId) &&
				(audience.length === 1 || claims.azp === clientId) &&
				(claims.azp === undefined || claims.azp === clientId) &&
				typeof claims.exp === "number" &&
				claims.exp > now - 5 &&
				(nonce === undefined || claims.nonce === nonce) &&
				text(claims.sub);
			if (good)
				return {
					subject: claims.sub as string,
					...(text(claims.email) ? { email: claims.email } : {}),
				};
		} catch {
			/* a damaged token */
		}
		throw new ChatGPTError("identity");
	}

	private async revoke(account: Account, tokens: Tokens): Promise<boolean> {
		try {
			const config = await (await this.deps.fetch(DISCOVERY)).json();
			const url = new URL(config.revocation_endpoint);
			if (url.origin !== ISSUER) return false;
			const response = await this.deps.fetch(
				url.toString(),
				form({
					token: tokens.refreshToken,
					token_type_hint: "refresh_token",
					client_id: account.clientId,
				}),
			);
			return response.status === 200;
		} catch {
			return false;
		}
	}
}
