/**
 * The fetch every hosted custom-endpoint request uses (WS4): model streams
 * (`ProviderRequestOptions.fetch`) and `/models` discovery. It is `safeFetch`
 * (src/agent/tools/safe-fetch.ts) with three layers, all judged by
 * `isPublicAddress` (loopback, private, CGNAT, link-local incl. cloud
 * metadata, unique-local and link-local IPv6, IPv4-mapped IPv6, …):
 *
 *  1. an IP-literal URL host that is not public is refused before any socket;
 *  2. a hostname is resolved first and refused if ANY of its addresses is not
 *     public, so no connection is attempted (resolve, then connect);
 *  3. every connection's actual peer is checked again before request bytes
 *     are sent, which also covers redirects and DNS rebinding.
 *
 * E2E only: with `ORBITUTOR_E2E=1` and `NODE_ENV !== "production"`,
 * `ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN` names one origin (the fake model on
 * 127.0.0.1) that may be reached, with redirects refused.
 */
import dns from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import { BlockedAddressError, createAddressCheckedAgent, isPublicAddress, safeFetch } from "@orbitutor/server/agent/tools/safe-fetch.ts";
import { desktopModelFetch, type ModelFetchPolicy } from "@orbitutor/server/server/model-fetch.ts";
import { isHosted } from "./mode.ts";

/** A request to a non-public address was refused before it was sent. */
export class BlockedModelAddressError extends Error {
	constructor() {
		super("refusing to connect to a private or local address");
		this.name = "BlockedModelAddressError";
	}
}

/** safeFetch's message for a refused peer (it rethrows BlockedAddressError as a plain Error). */
const BLOCKED = /^refusing to connect to a private or local address/;

type Env = Readonly<Record<string, string | undefined>>;

/** The one origin e2e may reach, or undefined (always undefined in production). */
export function e2eAllowedModelOrigin(env: Env = process.env): string | undefined {
	if (env.ORBITUTOR_E2E !== "1" || env.NODE_ENV === "production") return undefined;
	const raw = env.ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN;
	if (!raw) return undefined;
	try {
		const origin = new URL(raw).origin;
		return origin === "null" ? undefined : origin;
	} catch {
		return undefined;
	}
}

/** A connector lookup that resolves every address and refuses the host if
 *  any of them is not public (a rebinding name with one private answer
 *  included). `resolve` is injectable for offline tests. */
export function publicOnlyLookup(resolve: LookupFunction = dns.lookup as unknown as LookupFunction): LookupFunction {
	return (hostname, options, callback) => {
		resolve(hostname, { ...options, all: true }, (error, addresses) => {
			if (error) return callback(error, "", 0);
			const list = (Array.isArray(addresses) ? addresses : []) as dns.LookupAddress[];
			if (list.length === 0 || list.some((entry) => !isPublicAddress(entry.address))) {
				return callback(new BlockedAddressError(`refusing to connect to a private or local address (${hostname})`) as NodeJS.ErrnoException, "", 0);
			}
			if (options.all) (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
			else callback(null, list[0]!.address, list[0]!.family);
		});
	};
}

function requestUrl(input: string | URL | Request): string {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.href;
	// A Request carries its own body and headers that safeFetch's init does
	// not; the OpenAI client and discovery pass a URL string.
	throw new TypeError("hosted model fetch takes a URL, not a Request");
}

export interface HostedModelFetchOptions {
	/** DNS for the public-only path (tests); default node:dns. */
	resolve?: LookupFunction;
	/** Environment for the e2e allowance (tests); default process.env, read per request. */
	env?: () => Env;
}

/** Build a hosted model fetch (exported for tests; the app uses `hostedModelFetch`). */
export function createHostedModelFetch(options: HostedModelFetchOptions = {}): typeof globalThis.fetch {
	let publicOnly: ReturnType<typeof createAddressCheckedAgent> | undefined;
	let e2e: ReturnType<typeof createAddressCheckedAgent> | undefined;
	return async (input, init) => {
		const url = requestUrl(input);
		let target: URL;
		try { target = new URL(url); } catch { throw new TypeError("invalid model endpoint URL"); }
		if (target.protocol !== "http:" && target.protocol !== "https:") throw new TypeError("model endpoints must be http(s)");
		const allowed = e2eAllowedModelOrigin(options.env?.() ?? process.env);
		if (allowed !== undefined && target.origin === allowed) {
			e2e ??= createAddressCheckedAgent(() => true);
			return safeFetch(url, { ...init, redirect: "error" }, e2e);
		}
		const host = target.hostname.replace(/^\[|\]$/g, "");
		if (isIP(host) && !isPublicAddress(host)) throw new BlockedModelAddressError();
		publicOnly ??= createAddressCheckedAgent(isPublicAddress, { lookup: publicOnlyLookup(options.resolve) });
		try {
			return await safeFetch(url, init ?? {}, publicOnly);
		} catch (error) {
			if (error instanceof Error && BLOCKED.test(error.message)) throw new BlockedModelAddressError();
			throw error;
		}
	};
}

const fetchGlobal = globalThis as typeof globalThis & { __lhHostedModelFetch?: typeof globalThis.fetch };

/** fetch() for hosted custom endpoints: public addresses only (see above). */
export const hostedModelFetch: typeof globalThis.fetch = (input, init) =>
	(fetchGlobal.__lhHostedModelFetch ??= createHostedModelFetch())(input, init);

/** The model fetch policy hooks.ts installs: the public-address-only fetch
 * when hosted, the package default (no forced fetch) otherwise. */
export const hostedModelFetchPolicy: ModelFetchPolicy = {
	fetch: () => (isHosted() ? hostedModelFetch : desktopModelFetch.fetch()),
	refused: (error) => (isHosted() ? error instanceof BlockedModelAddressError : desktopModelFetch.refused(error)),
};
