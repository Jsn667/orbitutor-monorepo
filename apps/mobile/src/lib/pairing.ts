/**
 * Pairing with the desktop fork's phone gateway (electron/phone-access.cjs).
 * Pure functions with an injectable fetch, so tests run without a phone.
 *
 * QR payload (protocol 3; protocol 2 is the same with "lh":2):
 * {"lh":3,"name":"<mac>","urls":["https://100.x.y.z:47821", ...],"pin":"sha256/<base64>","code":"<one-use code>"}
 *
 * Protocol 3 (desktop 0.9.0): the Mac asks "Allow <phone>?" before it gives a
 * token. POST /phone/v1/pair answers 202 with a pairingId, and the phone polls
 * GET /phone/v1/pair/<pairingId> until the Mac answers (like the OAuth device
 * flow, RFC 8628). Protocol 2 (older Macs): the POST answers 200 with the
 * token. The phone accepts both, so it can ship before the 0.9.0 desktop.
 *
 * The gateway has a self-signed certificate. The phone trusts no CA for it:
 * every request goes through a PinnedFetch, which checks the SHA-256 of the
 * server's public key (SPKI) against the pin from the QR code after the TLS
 * handshake and before it sends the request. So a device at a saved address
 * on another network never gets the pairing code or the token.
 */

import { UserFacingError, userMessage, type UserMessage } from "./user-error";

/** The newest gateway protocol that the phone knows. */
export const PROTOCOL = 3;
/** The gateway protocols that the phone can pair with. */
export const SUPPORTED_PROTOCOLS: readonly number[] = [2, PROTOCOL];

export interface PairingPayload {
	/** The `lh` value of the QR code: one of SUPPORTED_PROTOCOLS. */
	protocol: number;
	name: string;
	urls: string[];
	/** "sha256/" + base64 SHA-256 of the gateway certificate's SPKI. */
	pin: string;
	code: string;
}

/** A paired desktop. The token is secret: keep it in the secure store only. */
export interface Connection {
	name: string;
	urls: string[];
	pin: string;
	token: string;
	deviceId: string;
	pairedAt: string;
}

/** Pairing failed. The text is written for the user (see user-error.ts). */
export class PairingError extends UserFacingError {
	constructor(text: UserMessage) {
		super(text);
		this.name = "PairingError";
	}
}

/** The server certificate does not have the pinned public key. Nothing was sent. */
export class PinMismatchError extends Error {
	constructor(message = "The server certificate does not match the pin.") {
		super(message);
		this.name = "PinMismatchError";
	}
}

/**
 * A fetch that pins. It must reject with PinMismatchError, before it sends a
 * byte of the request, when the server certificate's SPKI SHA-256 is not
 * `init.pin`. The app uses the native module (modules/pinned-fetch); tests
 * use a fake with an injected verifier.
 */
export type PinnedFetch = (url: string, init: RequestInit & { pin: string }) => Promise<Response>;

const PIN_PATTERN = /^sha256\/[A-Za-z0-9+/]{43}=$/;

export function isValidPin(pin: unknown): pin is string {
	return typeof pin === "string" && PIN_PATTERN.test(pin);
}

/**
 * A gateway address: https, a host and nothing else (no user info, path,
 * query or fragment). Returns the origin, or null when the text is not one.
 */
export function gatewayOrigin(text: unknown): string | null {
	if (typeof text !== "string") return null;
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || !url.hostname) return null;
	if (url.username || url.password || url.search || url.hash) return null;
	if (url.pathname !== "/" && url.pathname !== "") return null;
	// `new URL` accepts "https://host:443/" too; keep the text exactly an origin.
	if (text.replace(/\/$/, "") !== url.origin) return null;
	return url.origin;
}

export function parsePairingPayload(text: string): PairingPayload {
	let raw: unknown;
	try {
		// iOS smart punctuation (and some apps that share text) change typed
		// straight quotes to curly ones. The payload has no other double quotes.
		raw = JSON.parse(text.trim().replace(/[“”„‟″]/g, '"'));
	} catch {
		throw new PairingError(userMessage("This is not an OrbiTutor pairing code."));
	}
	const value = raw as {
		lh?: unknown;
		name?: unknown;
		urls?: unknown;
		pin?: unknown;
		code?: unknown;
	};
	if (typeof value !== "object" || value === null || !("lh" in value))
		throw new PairingError(userMessage("This is not an OrbiTutor pairing code."));
	if (typeof value.lh !== "number" || !SUPPORTED_PROTOCOLS.includes(value.lh))
		throw new PairingError(
			userMessage(
				"This pairing code is from a different OrbiTutor version. Update the app on the computer and on the phone.",
			),
		);
	if (typeof value.code !== "string" || value.code.length < 16)
		throw new PairingError(userMessage("The pairing code is incomplete."));
	if (!isValidPin(value.pin))
		throw new PairingError(
			userMessage(
				"The pairing code has no valid certificate pin. Show a new QR code on the computer.",
			),
		);
	const urls = Array.isArray(value.urls)
		? [...new Set(value.urls.map(gatewayOrigin).filter((u): u is string => u !== null))]
		: [];
	if (urls.length === 0)
		throw new PairingError(
			userMessage(
				"The computer has no network address. Connect it to Wi-Fi or Tailscale and show a new code.",
			),
		);
	return {
		protocol: value.lh,
		name: typeof value.name === "string" && value.name ? value.name : "your computer",
		urls,
		pin: value.pin,
		code: value.code,
	};
}

/**
 * fetch with a timeout. A timeout means "no answer from this address", not a
 * refusal. An abort of `outer` (Cancel) also stops the request.
 */
async function fetchWithTimeout(
	fetchImpl: PinnedFetch,
	url: string,
	init: RequestInit & { pin: string },
	ms: number,
	outer?: AbortSignal,
): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), ms);
	const onOuterAbort = () => controller.abort();
	outer?.addEventListener("abort", onOuterAbort);
	try {
		return await fetchImpl(url, { ...init, signal: controller.signal });
	} finally {
		clearTimeout(timer);
		outer?.removeEventListener("abort", onOuterAbort);
	}
}

/**
 * The text for a refused pairing, from the status. The phone never shows the
 * Mac's own `error` text. The gateway's texts (fork electron/phone-access.cjs)
 * are the same as most texts here.
 */
export function pairingRefusal(status: number): UserMessage {
	switch (status) {
		case 401:
			return userMessage(
				"The pairing code is not valid or has expired. Show a new QR code on the computer.",
			);
		case 403:
			return userMessage(
				"The computer did not allow this phone. Show a new QR code on the computer to try again.",
			);
		case 404:
			return userMessage(
				"This pairing ended on the computer. Show a new QR code on the computer, and then try again.",
			);
		case 408:
			return userMessage(
				"No one allowed this phone on the computer in time. Show a new QR code on the computer, and then try again.",
			);
		case 429:
			return userMessage(
				"Too many wrong pairing codes came from this phone. Show a new QR code on the computer.",
			);
		case 500:
			return userMessage(
				"The computer could not ask you to allow this phone. Show a new QR code on the computer, and then try again.",
			);
		case 502:
			return userMessage(
				"OrbiTutor on the computer is not ready. Wait a moment, and then try again.",
			);
		default:
			return userMessage(
				"The computer refused the pairing. Show a new QR code on the computer, and then try again.",
			);
	}
}

const STOPPED_ANSWERING = userMessage(
	"The computer stopped answering. Show a new QR code on the computer, and then try again.",
);
const INVALID_ANSWER = userMessage("The computer sent an invalid pairing answer.");

const isPinMismatch = (err: unknown) =>
	err instanceof PinMismatchError ||
	(err as { name?: unknown } | null)?.name === "PinMismatchError";

/** The user stopped the pairing on the phone (Cancel). Not an error to show. */
export class PairingCancelledError extends Error {
	constructor() {
		super("The pairing was cancelled on the phone.");
		this.name = "PairingCancelledError";
	}
}

/** The time that each pairing request can take. */
export const PAIR_REQUEST_TIMEOUT_MS = 4000;
/** The phone waits this much longer than the Mac's `expiresInMs`. */
export const PAIR_WAIT_MARGIN_MS = 10_000;
/** The gateway's poll id: 32 random bytes in base64url (fork `randomToken(32)`). */
const PAIRING_ID = /^[A-Za-z0-9_-]{43}$/;
// Limits on the Mac's numbers, so a wrong value cannot make the phone poll
// all the time or wait for hours.
const POLL_MIN_MS = 500;
const POLL_MAX_MS = 10_000;
const POLL_DEFAULT_MS = 2000;
const EXPIRES_MAX_MS = 5 * 60 * 1000;
const EXPIRES_DEFAULT_MS = 60_000;

function clampMs(value: unknown, min: number, max: number, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(min, value));
}

export interface PairOptions {
	/** The time limit for each request. Default PAIR_REQUEST_TIMEOUT_MS. */
	timeoutMs?: number;
	/** Abort to cancel the pairing. pair() then rejects with PairingCancelledError. */
	signal?: AbortSignal;
	/** Called once when the Mac asks the user to allow the phone (protocol 3). */
	onWaitingForAllow?: () => void;
	/** For tests: the clock and the wait between polls. */
	now?: () => number;
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal?.addEventListener("abort", done);
	});
}

type TokenAnswer = {
	token?: unknown;
	deviceId?: unknown;
	protocol?: unknown;
	server?: { name?: unknown };
};

/** Read a 200 answer that carries the token, and make the connection. */
async function connectionFrom(
	res: Response,
	payload: PairingPayload,
	url: string,
): Promise<Connection> {
	let body: TokenAnswer;
	try {
		body = (await res.json()) as TokenAnswer;
	} catch {
		throw new PairingError(INVALID_ANSWER);
	}
	if (
		typeof body !== "object" ||
		body === null ||
		typeof body.token !== "string" ||
		typeof body.deviceId !== "string"
	)
		throw new PairingError(INVALID_ANSWER);
	if (body.protocol !== payload.protocol)
		throw new PairingError(userMessage("The computer runs a different phone protocol version."));
	// The address that answered goes first: it is the one that works now.
	const urls = [url, ...payload.urls.filter((u) => u !== url)];
	const name = typeof body.server?.name === "string" ? body.server.name : payload.name;
	return {
		name,
		urls,
		pin: payload.pin,
		token: body.token,
		deviceId: body.deviceId,
		pairedAt: new Date().toISOString(),
	};
}

/**
 * Protocol 3: the Mac took the code and asks the user. Poll the same address
 * until the Mac answers. A network error or a timeout on one poll is not
 * final. The wait stops at `expiresInMs` plus PAIR_WAIT_MARGIN_MS.
 */
async function pollForAllow(
	res: Response,
	payload: PairingPayload,
	url: string,
	fetchImpl: PinnedFetch,
	options: Required<Pick<PairOptions, "timeoutMs" | "now" | "sleep">> & PairOptions,
): Promise<Connection> {
	const { signal, now, sleep, timeoutMs } = options;
	let start: { pairingId?: unknown; pollAfterMs?: unknown; expiresInMs?: unknown };
	try {
		start = (await res.json()) as typeof start;
	} catch {
		throw new PairingError(INVALID_ANSWER);
	}
	if (
		typeof start !== "object" ||
		start === null ||
		typeof start.pairingId !== "string" ||
		!PAIRING_ID.test(start.pairingId)
	)
		throw new PairingError(INVALID_ANSWER);
	const pollUrl = `${url}/phone/v1/pair/${start.pairingId}`;
	let pollAfter = clampMs(start.pollAfterMs, POLL_MIN_MS, POLL_MAX_MS, POLL_DEFAULT_MS);
	const expiresIn = clampMs(start.expiresInMs, 0, EXPIRES_MAX_MS, EXPIRES_DEFAULT_MS);
	const deadline = now() + expiresIn + PAIR_WAIT_MARGIN_MS;
	options.onWaitingForAllow?.();

	for (;;) {
		await sleep(Math.min(pollAfter, Math.max(0, deadline - now())), signal);
		if (signal?.aborted) throw new PairingCancelledError();
		if (now() >= deadline) throw new PairingError(STOPPED_ANSWERING);
		let poll: Response;
		try {
			poll = await fetchWithTimeout(
				fetchImpl,
				pollUrl,
				{ method: "GET", pin: payload.pin },
				timeoutMs,
				signal,
			);
		} catch {
			if (signal?.aborted) throw new PairingCancelledError();
			continue; // not final: the Mac keeps the pairing for 20 s without a poll
		}
		if (signal?.aborted) throw new PairingCancelledError();
		if (poll.status === 202) {
			const body = (await poll.json().catch(() => null)) as { pollAfterMs?: unknown } | null;
			pollAfter = clampMs(body?.pollAfterMs, POLL_MIN_MS, POLL_MAX_MS, pollAfter);
			continue;
		}
		if (poll.status === 200) return connectionFrom(poll, payload, url);
		throw new PairingError(pairingRefusal(poll.status));
	}
}

/**
 * Try each address in order. The first address that answers (and passes the
 * pin) decides: a refusal there is final (the code is one-use). An
 * unreachable address, or one with another certificate, moves on. A 202
 * (protocol 3) starts the poll at that address.
 */
export async function pair(
	payload: PairingPayload,
	deviceName: string,
	fetchImpl: PinnedFetch,
	options: PairOptions = {},
): Promise<Connection> {
	const settings = {
		...options,
		timeoutMs: options.timeoutMs ?? PAIR_REQUEST_TIMEOUT_MS,
		now: options.now ?? Date.now,
		sleep: options.sleep ?? defaultSleep,
	};
	const { signal } = settings;
	if (!isValidPin(payload.pin))
		throw new PairingError(
			userMessage(
				"The pairing code has no valid certificate pin. Show a new QR code on the computer.",
			),
		);
	let mismatch = false;
	for (const candidate of payload.urls) {
		if (signal?.aborted) throw new PairingCancelledError();
		const url = gatewayOrigin(candidate);
		if (!url) continue;
		let res: Response;
		try {
			res = await fetchWithTimeout(
				fetchImpl,
				`${url}/phone/v1/pair`,
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ code: payload.code, deviceName }),
					pin: payload.pin,
				},
				settings.timeoutMs,
				signal,
			);
		} catch (err) {
			if (signal?.aborted) throw new PairingCancelledError();
			if (isPinMismatch(err)) mismatch = true;
			continue;
		}
		if (res.status === 202) return pollForAllow(res, payload, url, fetchImpl, settings);
		if (!res.ok) throw new PairingError(pairingRefusal(res.status));
		return connectionFrom(res, payload, url);
	}
	if (mismatch)
		throw new PairingError(
			userMessage(
				`A device answered at the address of ${payload.name}, but it is not ${payload.name}. Nothing was sent. Check the network, then show a new QR code on the computer.`,
			),
		);
	throw new PairingError(
		userMessage(
			`The phone cannot reach ${payload.name}. Check that the phone and the computer are on the same Wi-Fi or both on Tailscale.`,
		),
	);
}

export type ReachResult =
	| { kind: "ok"; url: string }
	| { kind: "unpaired" } // the Mac (pin passed) answered and refused this token
	| { kind: "unreachable"; wrongCertificate: boolean }; // wrongCertificate: an address answered with another certificate

/** Find the first address that answers a ping with this token. A 401 counts
 * only from a server that passed the pin (the PinnedFetch guarantees it). */
export async function findReachableUrl(
	connection: Connection,
	fetchImpl: PinnedFetch,
	timeoutMs = 3000,
): Promise<ReachResult> {
	let wrongCertificate = false;
	if (!isValidPin(connection.pin)) return { kind: "unreachable", wrongCertificate };
	for (const candidate of connection.urls) {
		const url = gatewayOrigin(candidate);
		if (!url) continue;
		try {
			const res = await fetchWithTimeout(
				fetchImpl,
				`${url}/phone/v1/ping`,
				{ headers: { authorization: `Bearer ${connection.token}` }, pin: connection.pin },
				timeoutMs,
			);
			if (res.status === 401) return { kind: "unpaired" };
			if (res.ok) return { kind: "ok", url };
		} catch (err) {
			if (isPinMismatch(err)) wrongCertificate = true;
			/* try the next address */
		}
	}
	return { kind: "unreachable", wrongCertificate };
}

/**
 * The fetch that the shared SessionModel and the screens use. Upstream code
 * calls relative paths ("/api/chat"); this adds the Mac address, the token
 * and the pin.
 */
export function remoteFetch(
	baseUrl: string,
	connection: Pick<Connection, "token" | "pin">,
	fetchImpl: PinnedFetch,
): typeof globalThis.fetch {
	const origin = gatewayOrigin(baseUrl);
	if (!origin) throw new Error(`remoteFetch: not an https gateway address: ${baseUrl}`);
	if (!isValidPin(connection.pin)) throw new Error("remoteFetch: the connection has no valid pin");
	return ((input: RequestInfo | URL, init?: RequestInit) => {
		const path =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.pathname + input.search
					: input.url;
		if (!path.startsWith("/") || path.startsWith("//"))
			throw new Error(`remoteFetch: expected a relative path, got ${path}`);
		const headers = new Headers(init?.headers);
		headers.set("authorization", `Bearer ${connection.token}`);
		return fetchImpl(`${origin}${path}`, { ...init, headers, pin: connection.pin });
	}) as typeof globalThis.fetch;
}
