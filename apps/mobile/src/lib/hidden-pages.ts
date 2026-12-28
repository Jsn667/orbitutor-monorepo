/**
 * The hidden page of the assistants (D-031): it tests a demo and draws a
 * figure, one page at a time, with the page rules of the lesson
 * (artifact-html.ts). components/hidden-page.tsx shows the page. The answers
 * come from model code, so this file reads them as untrusted data. The errors
 * are fixed texts: the assistant reads them and tries again.
 */
import { pagesLimited } from "./app-guards";
import { demoPage, figurePage } from "./artifact-html";
import { blockedSources, svgNaturalWidth } from "./artifacts";
import { demoTestScript, MAX_ERROR_CHARS, MAX_ERRORS, MAX_PROBE_CHARS } from "./demo-test-script";
import { DEMO_CDN_HOSTS } from "./shared";

/** How long a page can take. The engine's tools stop after 30 s. */
export const PAGE_WAIT_MS = 20_000;
/** The desktop's wait for the scripts of a demo. */
const SETTLE_MS = 2000;
/** The longest side of a figure's picture, in px. */
const MAX_SIDE = 1400;

/** The longest message of a page. The bridge gives it to the app as one text. */
export const MAX_DEMO_MESSAGE = 200_000;
/** A PNG of MAX_SIDE by MAX_SIDE with no compression is about 10.5 million characters. */
export const MAX_FIGURE_MESSAGE = 11_000_000;

const LIST_NAMES = ["consoleErrors", "pageErrors", "failedRequests"] as const;
type Lists = Record<(typeof LIST_NAMES)[number], string[]>;
export type DemoReport = Lists & { probeResult?: string; ok: boolean };

export interface HiddenPage {
	id: number;
	html: string;
	demo: boolean;
	/** Runs in our own page after it loads, not in the demo. */
	script: string;
}

type Job = HiddenPage & {
	maxMessage: number;
	/** The value of a message, or undefined when the message is not an answer. */
	read(message: Record<string, unknown>): unknown;
	done(value: unknown): void;
	fail(error: Error): void;
};

/** Our page around the demo: it passes on only the report of the demo's own frame. */
const DEMO_BRIDGE = `(function () {
	var frame = document.querySelector("iframe");
	window.addEventListener("message", function (event) {
		var data = event.data;
		if (event.source !== frame.contentWindow || !data || data.type !== "lh-demo-test") return;
		window.ReactNativeWebView.postMessage(JSON.stringify({
			type: "demo-test",
			consoleErrors: data.consoleErrors,
			pageErrors: data.pageErrors,
			failedRequests: data.failedRequests,
			probeResult: data.probeResult
		}));
	});
})();
true;`;

/** Our page around a figure: it draws the picture on white and gives a PNG. */
const FIGURE_BRIDGE = `(function () {
	var image = document.querySelector("img");
	function send(answer) {
		window.ReactNativeWebView.postMessage(JSON.stringify(answer));
	}
	function draw() {
		try {
			var width = image.naturalWidth || 900;
			var height = image.naturalHeight || 700;
			var scale = Math.min(${MAX_SIDE} / Math.max(width, height), 2);
			var canvas = document.createElement("canvas");
			canvas.width = Math.max(1, Math.round(width * scale));
			canvas.height = Math.max(1, Math.round(height * scale));
			var context = canvas.getContext("2d");
			context.fillStyle = "#fff";
			context.fillRect(0, 0, canvas.width, canvas.height);
			context.drawImage(image, 0, 0, canvas.width, canvas.height);
			send({ type: "figure-png", data: canvas.toDataURL("image/png").split(",")[1] });
		} catch (e) {
			send({ type: "figure-error" });
		}
	}
	image.addEventListener("error", function () { send({ type: "figure-error" }); });
	if (!image.complete) image.addEventListener("load", draw);
	else if (image.naturalWidth === 0) send({ type: "figure-error" });
	else draw();
})();
true;`;

function readDemo(message: Record<string, unknown>): DemoReport | undefined {
	if (message.type !== "demo-test") return undefined;
	const lists = {} as Lists;
	for (const name of LIST_NAMES) {
		const list = message[name];
		if (!Array.isArray(list)) return undefined;
		lists[name] = list.slice(0, MAX_ERRORS).map((line) => String(line).slice(0, MAX_ERROR_CHARS));
	}
	const { probeResult } = message;
	return {
		...lists,
		...(typeof probeResult === "string"
			? { probeResult: probeResult.slice(0, MAX_PROBE_CHARS) }
			: {}),
		ok: LIST_NAMES.every((name) => lists[name].length === 0),
	};
}

function readFigure({ type, data }: Record<string, unknown>): string | Error | undefined {
	if (type === "figure-error")
		return new Error("the SVG cannot be drawn. Check that it is complete, with no foreignObject");
	return type === "figure-png" && typeof data === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(data)
		? data
		: undefined;
}

export type HiddenPages = ReturnType<typeof createHiddenPages>;

/** `limited`: true when a page can reach only the CDN hosts (modules/app-guards). */
export function createHiddenPages(limited = pagesLimited) {
	const queue: Job[] = [];
	const listeners = new Set<() => void>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let ids = 0;
	let away = false;

	/** The time of the first page. iOS stops a page in the background, so no time runs there. */
	function wait() {
		clearTimeout(timer);
		const [job] = queue;
		if (job && !away)
			timer = setTimeout(() => end(job.id, new Error("the page did not answer")), PAGE_WAIT_MS);
	}
	/** Shows the first page of the queue. */
	function next() {
		wait();
		for (const listener of listeners) listener();
	}
	function end(id: number, value: unknown) {
		if (queue[0]?.id !== id) return;
		const job = queue.shift()!;
		next();
		if (value instanceof Error) job.fail(value);
		else job.done(value);
	}
	function run<T>(
		html: string,
		demo: boolean,
		script: string,
		read: Job["read"],
		maxMessage: number,
	): Promise<T> {
		return new Promise<T>((done, fail) => {
			queue.push({
				id: ++ids,
				html,
				demo,
				script,
				read,
				maxMessage,
				done: done as Job["done"],
				fail,
			});
			if (queue.length === 1) next();
		});
	}

	return {
		/** The desktop's `HeadlessApi.runDemo`. */
		async runDemo(
			html: string,
			{ probe, settleMs = SETTLE_MS }: { probe?: string; settleMs?: number } = {},
		): Promise<DemoReport> {
			// Model code runs here with no tap, so it must not reach another host.
			if (!limited()) throw new Error("this version of iOS cannot test a demo");
			const page = demoPage(html, demoTestScript(probe, settleMs));
			const report = await run<DemoReport>(page, true, DEMO_BRIDGE, readDemo, MAX_DEMO_MESSAGE);
			const blocked = blockedSources(html).map(
				(host) =>
					`${host} (the phone blocks this host. Use only ${DEMO_CDN_HOSTS.join(", ")}, or no file)`,
			);
			if (blocked.length === 0) return report;
			return { ...report, failedRequests: [...blocked, ...report.failedRequests], ok: false };
		},
		/** A PNG of the figure, as base64. */
		renderSvg: (svg: string) =>
			run<string>(
				figurePage(svg, svgNaturalWidth(svg)),
				false,
				FIGURE_BRIDGE,
				readFigure,
				MAX_FIGURE_MESSAGE,
			),

		/** The app goes to the background. */
		pause() {
			away = true;
			clearTimeout(timer);
		},
		/** The app comes back: the page goes on, and gets its whole time again. */
		resume() {
			away = false;
			wait();
		},

		// For the component that shows the page.
		current: (): HiddenPage | null => queue[0] ?? null,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => void listeners.delete(listener);
		},
		received(id: number, raw: string) {
			const [job] = queue;
			if (job?.id !== id) return;
			if (raw.length > job.maxMessage) return end(id, new Error("the page sent too much data"));
			let message: unknown;
			try {
				message = JSON.parse(raw);
			} catch {
				return;
			}
			if (typeof message !== "object" || message === null) return;
			const value = job.read(message as Record<string, unknown>);
			if (value !== undefined) end(id, value);
		},
		stopped: (id: number) => end(id, new Error("the page stopped")),
	};
}

/** The hidden page of this app run. */
export const hiddenPages = createHiddenPages();
