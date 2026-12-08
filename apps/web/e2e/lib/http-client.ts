/**
 * A cookie-carrying HTTP client for API-level e2e checks, and the OAuth
 * sign-in flow driven by plain HTTP against the mock IdP (no browser).
 *
 * Mutating requests send `Origin: <base>` by default, like a same-origin
 * browser fetch; pass `origin: null` to omit it or a string to forge it.
 */
import { AUTH, MOCK_PROVIDER_ID, PAGES, SESSION_COOKIE } from "../contracts.ts";
import type { MockOidc, MockUser } from "../../dev/mock-oidc.ts";

export interface SetCookie {
	name: string;
	value: string;
	attributes: Record<string, string | true>;
	raw: string;
}

export function parseSetCookie(raw: string): SetCookie {
	const [pair, ...attrs] = raw.split(";");
	const eq = pair!.indexOf("=");
	const attributes: Record<string, string | true> = {};
	for (const attr of attrs) {
		const i = attr.indexOf("=");
		const key = (i === -1 ? attr : attr.slice(0, i)).trim().toLowerCase();
		if (key) attributes[key] = i === -1 ? true : attr.slice(i + 1).trim();
	}
	return { name: pair!.slice(0, eq).trim(), value: pair!.slice(eq + 1).trim(), attributes, raw };
}

export class CookieJar {
	readonly cookies = new Map<string, string>();
	/** Every Set-Cookie seen, in order. */
	readonly history: SetCookie[] = [];

	absorb(headers: Headers) {
		for (const raw of headers.getSetCookie()) {
			const c = parseSetCookie(raw);
			this.history.push(c);
			const maxAge = c.attributes["max-age"];
			const expires = c.attributes.expires;
			const expired = (typeof maxAge === "string" && Number(maxAge) <= 0) || (typeof expires === "string" && Date.parse(expires) < Date.now()) || c.value === "";
			if (expired) this.cookies.delete(c.name);
			else this.cookies.set(c.name, c.value);
		}
	}
	header(): string {
		return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
	}
	get(name: string) {
		return this.cookies.get(name);
	}
	clone(): CookieJar {
		const jar = new CookieJar();
		for (const [k, v] of this.cookies) jar.cookies.set(k, v);
		return jar;
	}
}

export interface RequestOptions {
	method?: string;
	json?: unknown;
	body?: BodyInit;
	headers?: Record<string, string>;
	/** null = no Origin header; undefined = same origin. */
	origin?: string | null;
	signal?: AbortSignal;
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

export class ApiClient {
	constructor(
		readonly base: string,
		readonly jar = new CookieJar(),
	) {}

	async request(path: string, options: RequestOptions = {}): Promise<Response> {
		const method = (options.method ?? (options.json !== undefined ? "POST" : "GET")).toUpperCase();
		const headers: Record<string, string> = { ...options.headers };
		const cookie = this.jar.header();
		if (cookie) headers.cookie = cookie;
		if (options.origin !== null && (options.origin !== undefined || !SAFE.has(method))) headers.origin = options.origin ?? new URL(this.base).origin;
		let body = options.body;
		if (options.json !== undefined) {
			headers["content-type"] = "application/json";
			body = JSON.stringify(options.json);
		}
		const url = /^https?:/.test(path) ? path : `${this.base}${path}`;
		const res = await fetch(url, { method, headers, body, redirect: "manual", signal: options.signal ?? AbortSignal.timeout(60_000) });
		this.jar.absorb(res.headers);
		return res;
	}

	async json<T = unknown>(path: string, options: RequestOptions = {}): Promise<{ status: number; body: T; res: Response }> {
		const res = await this.request(path, options);
		const text = await res.text();
		let body: unknown = text;
		try {
			body = text ? JSON.parse(text) : null;
		} catch {
			/* not JSON */
		}
		return { status: res.status, body: body as T, res };
	}

	/** Same cookies, independent jar (e.g. to replay an old session). */
	fork(): ApiClient {
		return new ApiClient(this.base, this.jar.clone());
	}

	session(): string | undefined {
		return this.jar.get(SESSION_COOKIE);
	}
}

export interface SignInTrace {
	authorizeUrl: URL;
	/** The IdP's redirect back to the app (carries code + state). */
	callbackUrl: URL;
	callbackStatus: number;
	/** Where the app sends the browser after the callback. */
	finalLocation: string | null;
	setCookies: SetCookie[];
}

/** Sign-in is rate limited per client IP (decisions log: 20 per 10 s) and
 * every e2e request comes from 127.0.0.1. Better Auth's limiter resets its
 * count only after a quiet gap of a whole window since the last request
 * (better-auth/dist/api/rate-limiter), so steady traffic at any rate trips
 * it after 20. Every helper that starts a sign-in takes a slot first: after
 * 16 starts without a gap, it waits for the gap. The rate-limit test calls
 * the route directly. */
const SIGN_IN_WINDOW_MS = 10_000;
let signInBurst = 0;
let lastSignInStart = 0;
export async function signInSlot() {
	const quiet = Date.now() - lastSignInStart;
	if (quiet > SIGN_IN_WINDOW_MS + 500) signInBurst = 0;
	else if (signInBurst >= 16) {
		await new Promise((r) => setTimeout(r, SIGN_IN_WINDOW_MS + 500 - quiet));
		signInBurst = 0;
	}
	signInBurst++;
	lastSignInStart = Date.now();
}

/** The rate-limit test exhausts the limit on purpose; later sign-ins must
 * first wait out a full quiet window. */
export function signInLimitExhausted() {
	signInBurst = Number.POSITIVE_INFINITY;
	lastSignInStart = Date.now();
}

/** Start a sign-in: returns the IdP authorize URL (state + PKCE inside). */
export async function beginSignIn(client: ApiClient, callbackURL: string = PAGES.chatNew): Promise<{ status: number; authorizeUrl?: URL; body: unknown }> {
	await signInSlot();
	const { status, body } = await client.json<{ url?: string }>(AUTH.signIn, { method: "POST", json: { provider: MOCK_PROVIDER_ID, callbackURL } });
	const url = body && typeof body === "object" && typeof (body as { url?: unknown }).url === "string" ? new URL((body as { url: string }).url) : undefined;
	return { status, authorizeUrl: url, body };
}

/** Ask the mock IdP to authorize; returns its redirect to the app callback. */
export async function authorizeAt(oidc: MockOidc, authorizeUrl: URL, user: MockUser): Promise<URL> {
	const state = authorizeUrl.searchParams.get("state");
	if (state) oidc.userForState(state, user);
	else oidc.nextUser(user);
	const res = await fetch(authorizeUrl, { redirect: "manual" });
	await res.arrayBuffer();
	const location = res.headers.get("location");
	if (res.status !== 302 || !location) throw new Error(`mock IdP authorize answered ${res.status}`);
	return new URL(location);
}

/** Full sign-in over HTTP. Throws unless the app sets a session cookie. */
export async function signIn(base: string, oidc: MockOidc, user: MockUser, options: { callbackURL?: string; client?: ApiClient } = {}): Promise<{ client: ApiClient; trace: SignInTrace }> {
	const client = options.client ?? new ApiClient(base);
	const start = await beginSignIn(client, options.callbackURL);
	if (!start.authorizeUrl) throw new Error(`sign-in start answered ${start.status}: ${JSON.stringify(start.body)}`);
	const callbackUrl = await authorizeAt(oidc, start.authorizeUrl, user);
	const before = client.jar.history.length;
	const res = await client.request(callbackUrl.toString());
	await res.arrayBuffer();
	const trace: SignInTrace = {
		authorizeUrl: start.authorizeUrl,
		callbackUrl,
		callbackStatus: res.status,
		finalLocation: res.headers.get("location"),
		setCookies: client.jar.history.slice(before),
	};
	if (!client.session()) throw new Error(`no ${SESSION_COOKIE} after callback (status ${res.status})`);
	return { client, trace };
}
