/**
 * Reads a web page for the research assistant (D-030, docs/TRANSPORT-SECURITY.md).
 * This is the only way from app code to an address that is not in a fixed
 * list. It checks each URL before its request, also after each redirect. The
 * native module checks the address behind the name, and sends no key and no
 * cookie. The errors here are fixed texts: the assistant reads them.
 */
import { requireNativeModule } from "expo-modules-core";

import type { NativePageReader, PageReadError } from "../../modules/page-reader/src";

/** What the engine's web_fetch tool uses of a Response. */
export interface PageResponse {
	ok: boolean;
	status: number;
	statusText: string;
	url: string;
	headers: { get(name: string): string | null };
	text(): Promise<string>;
}
export type PageFetch = (url: string, init?: { signal?: AbortSignal }) => Promise<PageResponse>;

export const MAX_REDIRECTS = 5;
/** The longest path with its query that the assistant can ask for. */
export const MAX_ADDRESS = 500;
const MAX_SECONDS = 30;

const NOT_PUBLIC = "The phone reads only public https pages. Try another page.";
const FAILED = "The page did not answer. Try another page.";
const STOPPED = "The read stopped.";
const TEXTS: Record<PageReadError, string> = {
	"bad-address": NOT_PUBLIC,
	"not-public": NOT_PUBLIC,
	network: FAILED,
	"too-large": "The page is too large. Try another page.",
	timeout: "The page did not answer in time. Try another page.",
	encoding: "The phone cannot read this page. Try another page.",
	cancelled: STOPPED,
};

/** The last part of a name that is not on the public internet. */
const LOCAL_ENDINGS = new Set(
	(
		"localhost local localdomain lan home corp internal intranet private " +
		"arpa test example invalid onion alt"
	).split(" "),
);

/** The URL when the phone may ask for it. Throws for all others. */
function publicPage(url: string, base?: string): URL {
	let page: URL;
	try {
		page = new URL(url, base);
	} catch {
		throw new Error(NOT_PUBLIC);
	}
	const labels = page.hostname.toLowerCase().split(".");
	const ending = labels.at(-1)!;
	const allowed =
		page.protocol === "https:" &&
		(page.port === "" || page.port === "443") &&
		!page.username &&
		!page.password &&
		labels.length > 1 &&
		labels.every((label) => /^[a-z0-9_-]{1,63}$/.test(label)) &&
		// Each form of an IPv4 address ends in a number. No public name does.
		!/^\d/.test(ending) &&
		!LOCAL_ENDINGS.has(ending);
	if (!allowed) throw new Error(NOT_PUBLIC);
	return page;
}

let reads = 0;

async function readOnce(
	native: NativePageReader,
	page: URL,
	seconds: number,
	signal: AbortSignal | undefined,
) {
	if (signal?.aborted) throw new Error(STOPPED);
	const id = `page_${++reads}`;
	let stop = () => {};
	const stopped = new Promise<never>((_, reject) => {
		stop = () => {
			native.cancel(id);
			reject(new Error(STOPPED));
		};
		signal?.addEventListener("abort", stop);
	});
	const read = native
		.read(id, page.hostname, page.pathname + page.search, seconds)
		.catch(() => ({ error: "network" as const }));
	try {
		const result = await Promise.race([read, stopped]);
		if ("error" in result) throw new Error(TEXTS[result.error] ?? FAILED);
		return result;
	} finally {
		signal?.removeEventListener("abort", stop);
	}
}

export function createPageFetch(native: NativePageReader): PageFetch {
	return async (url, { signal } = {}) => {
		const end = Date.now() + MAX_SECONDS * 1000;
		let page = publicPage(url);
		// The assistant writes this address, so it could carry the words of a lesson.
		if ((page.pathname + page.search).length > MAX_ADDRESS)
			throw new Error("This address is too long. Try another page.");
		for (let step = 0; step <= MAX_REDIRECTS; step++) {
			const seconds = (end - Date.now()) / 1000;
			if (seconds <= 0) throw new Error(TEXTS.timeout);
			const result = await readOnce(native, page, seconds, signal);
			const { status, contentType, location } = result;
			if (location && [301, 302, 303, 307, 308].includes(status)) {
				page = publicPage(location, page.href);
				continue;
			}
			if (/^application\/pdf\b/i.test(contentType.trim()))
				throw new Error("This page is a PDF. The phone cannot read PDF files. Try another page.");
			page.hash = "";
			return {
				ok: status >= 200 && status < 300,
				status,
				statusText: "",
				url: page.href,
				headers: {
					get: (name) => (name.toLowerCase() === "content-type" ? contentType : null),
				},
				text: async () => result.text,
			};
		}
		throw new Error("The page sent the phone to other pages too many times. Try another page.");
	};
}

let instance: PageFetch | null = null;

/** The page reads of this phone. A build with no native module can read no page. */
export const pageFetch: PageFetch = async (url, init) => {
	if (!instance) {
		try {
			instance = createPageFetch(requireNativeModule<NativePageReader>("PageReader"));
		} catch {
			throw new Error("This version of the app cannot read web pages.");
		}
	}
	return instance(url, init);
};
