/**
 * Phone versions of what the desktop's assistants (sub-agents) need from the
 * computer (issue 12 F1): the hidden browser, the page reads and the files of
 * a run. scripts/solo-engine/build.cjs puts them in place of the server's
 * files through replacements.ts. The app gives the real parts.
 */
import { parseHTML } from "linkedom";

/** The result of a demo test (HeadlessApi in subagents/headless.ts). */
export interface DemoRunResult {
	consoleErrors: string[];
	pageErrors: string[];
	failedRequests: string[];
	probeResult?: unknown;
	ok: boolean;
}

export interface AssistantParts {
	runDemo(html: string, options?: { probe?: string; settleMs?: number }): Promise<DemoRunResult>;
	/** A PNG of the figure, as base64. */
	renderSvg(svg: string): Promise<string>;
	/** One public web page (D-030). */
	readPage(url: string, init?: { signal?: AbortSignal }): Promise<unknown>;
}

let parts: AssistantParts | null = null;

export function configureAssistants(next: AssistantParts): void {
	parts = next;
}

const notHere = () => new Error("This tool is not available on the phone.");
const ready = (): AssistantParts => {
	if (!parts) throw notHere();
	return parts;
};

// agent/subagents/headless.ts
const headless = {
	available: () => parts !== null,
	unavailableReason: () => (parts ? null : "the phone cannot test it now"),
	runDemo: async (...args: Parameters<AssistantParts["runDemo"]>) => ready().runDemo(...args),
	renderSvg: async (svg: string) => ready().renderSvg(svg),
	renderPdfPages: async () => {
		throw notHere();
	},
};
export const headlessOverride: { current?: typeof headless } = {};
export const getHeadless = () => headless;

// agent/image-processing/index.ts: the hidden page already gives a small PNG.
export const processImage = async (png: unknown) =>
	typeof png === "string"
		? { ok: true, data: png, mimeType: "image/png", hints: [] }
		: { ok: false, message: "The phone cannot read this picture." };

// agent/tools/safe-fetch.ts
export const safeFetch = async (url: string, init?: { signal?: AbortSignal }) =>
	ready().readPage(url, { signal: init?.signal });

// agent/subagents/pdf-reader.ts, agent/tools/pdf-read.ts and pdf-figure.ts: no PDFs yet (F2).
export const runPdfReaderAgent = async () => {
	throw notHere();
};
export const createPdfReadTools = () => ({});
export const loadPdfFigureSource = async () => {
	throw notHere();
};

// server/keys.ts and server/stores.ts, for server/search.ts: the app gives the keys.
export const keyValue = () => undefined;
export const effectiveSettings = () => {
	throw notHere();
};

// node:fs/promises, node:os and node:path in subagents/runner.ts: the folder
// for the PDFs of a research run. The phone makes no folder.
export const mkdtemp = async (prefix: string) => prefix;
export const rm = async () => {};
export const tmpdir = () => "";
export const join = (...names: string[]) => names.join("/");

// @mixmark-io/domino, for turndown: the DOM of linkedom, which web.ts already
// has. Domino uses `with`, and Hermes does not know it.
export const createDocument = (html: string) =>
	parseHTML(`<!doctype html><html><body>${html}</body></html>`).document;
