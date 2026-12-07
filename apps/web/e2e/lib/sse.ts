/** Server-Sent Events reading for the e2e suites (same frame rules as
 * tests/integration/phone-gateway-server.test.ts, plus comment lines). */

export interface SseFrame {
	event?: string;
	id?: string;
	data: string;
}

export interface SseRead {
	status: number;
	headers: Headers;
	frames: SseFrame[];
	/** Comment lines (`: ping`), with the ms since open each arrived. */
	comments: Array<{ text: string; atMs: number }>;
	/** Every byte received, decoded. */
	raw: string;
	ended: boolean;
	/** ms from request start to the first frame for which `first` matched. */
	firstMatchMs?: number;
}

export interface SseOptions {
	/** Stop when this returns true. */
	until?: (frames: SseFrame[]) => boolean;
	/** Record when this first matches a frame (e.g. first text token). */
	first?: (frame: SseFrame) => boolean;
	/** Stop after this long without failing (listen windows). */
	maxMs?: number;
	/** Set when the request was started earlier (latency spans). */
	startedAt?: number;
}

export async function readSse(res: Response, options: SseOptions = {}): Promise<SseRead> {
	const start = options.startedAt ?? performance.now();
	const out: SseRead = { status: res.status, headers: res.headers, frames: [], comments: [], raw: "", ended: false };
	if (!res.body) return { ...out, ended: true };
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	const deadline = Date.now() + (options.maxMs ?? 60_000);
	try {
		while (Date.now() < deadline) {
			const remaining = Math.max(1, deadline - Date.now());
			let timer: ReturnType<typeof setTimeout> | undefined;
			const next = await Promise.race([reader.read(), new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), remaining)))]);
			clearTimeout(timer);
			if (next === "timeout") break;
			if (next.done) {
				out.ended = true;
				break;
			}
			const text = decoder.decode(next.value, { stream: true });
			out.raw += text;
			buffer += text;
			let cut: number;
			while ((cut = buffer.indexOf("\n\n")) >= 0) {
				const block = buffer.slice(0, cut);
				buffer = buffer.slice(cut + 2);
				const frame: SseFrame = { data: "" };
				for (const line of block.split("\n")) {
					if (line.startsWith(":")) out.comments.push({ text: line.slice(1).trim(), atMs: performance.now() - start });
					else if (line.startsWith("event: ")) frame.event = line.slice(7);
					else if (line.startsWith("id: ")) frame.id = line.slice(4);
					else if (line.startsWith("data: ")) frame.data += line.slice(6);
				}
				if (frame.event === undefined && frame.data === "") continue;
				out.frames.push(frame);
				if (out.firstMatchMs === undefined && options.first?.(frame)) out.firstMatchMs = performance.now() - start;
				if (options.until?.(out.frames)) return out;
			}
		}
		return out;
	} finally {
		await reader.cancel().catch(() => undefined);
	}
}

/** The newest assistant text in a chat stream (message_update carries the
 * whole message so far). */
export function latestText(frames: SseFrame[]): string {
	const events = frames.filter((f) => f.data && f.data !== "[DONE]").map((f) => JSON.parse(f.data) as { type?: string; message?: { role?: string; content?: Array<{ type: string; text?: string }> } });
	const last = events.filter((e) => (e.type === "message_update" || e.type === "message_end") && e.message?.role === "assistant").at(-1);
	return (last?.message?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
}

export const isDone = (frames: SseFrame[]) => frames.at(-1)?.data === "[DONE]";
