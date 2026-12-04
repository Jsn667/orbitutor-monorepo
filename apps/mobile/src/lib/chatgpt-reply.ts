/**
 * One short reply from the learner's ChatGPT plan (issue 16): the model list
 * and one streamed Responses request. Issue 12 replaces it with the lesson
 * engine.
 */
import { API, ChatGPTError } from "./chatgpt-auth";

export interface Reply {
	model: string;
	text: string;
	/** The time to the first words, and to the end. */
	firstMs: number;
	totalMs: number;
}

async function send(request: () => Promise<Response>): Promise<Response> {
	let response: Response;
	try {
		response = await request();
	} catch {
		throw new ChatGPTError("network");
	}
	if (response.ok) return response;
	const { status } = response;
	if (status === 401) throw new ChatGPTError("expired");
	if (status === 403) throw new ChatGPTError("notAllowed");
	if (status === 429) throw new ChatGPTError("limit");
	throw new ChatGPTError(status >= 500 ? "unavailable" : "request");
}

export async function firstModel(doFetch: typeof fetch, token: string): Promise<string> {
	const headers = { Authorization: `Bearer ${token}` };
	const response = await send(() => doFetch(`${API}/models`, { headers }));
	const body = await response.json().catch(() => null);
	const models: { slug?: unknown; visibility?: unknown }[] = Array.isArray(body?.models)
		? body.models
		: [];
	const model = models.find((m) => m.visibility === "list" && typeof m.slug === "string");
	if (!model) throw new ChatGPTError("noModel");
	return model.slug as string;
}

export async function askOnce(
	doFetch: typeof fetch,
	token: string,
	question: string,
	onText: (text: string) => void,
	now: () => number = Date.now,
): Promise<Reply> {
	const model = await firstModel(doFetch, token);
	const started = now();
	const response = await send(() =>
		doFetch(`${API}/responses`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"content-type": "application/json",
				accept: "text/event-stream",
			},
			body: JSON.stringify({
				model,
				instructions: "Answer in one short sentence.",
				input: [{ role: "user", content: question }],
				store: false,
				stream: true,
			}),
		}),
	);
	let text = "";
	let firstMs = 0;
	let completed = false;
	const line = (raw: string) => {
		if (!raw.startsWith("data:")) return;
		let event: { type?: string; delta?: string; response?: { error?: { code?: string } } };
		try {
			event = JSON.parse(raw.slice(5));
		} catch {
			return; // "[DONE]" or a comment
		}
		if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
			firstMs ||= now() - started;
			text += event.delta;
			onText(text);
		} else if (event.type === "response.completed") completed = true;
		else if (event.type === "response.failed")
			throw new ChatGPTError(
				event.response?.error?.code === "subscription_sharing_usage_limit_exceeded"
					? "limit"
					: "incomplete",
			);
	};
	const reader = response.body?.getReader();
	if (!reader) throw new ChatGPTError("incomplete");
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const lines = buffer.split("\n");
			buffer = lines.pop()!;
			lines.forEach((l) => line(l.trimEnd()));
		}
		line(buffer.trimEnd());
	} catch (e) {
		throw e instanceof ChatGPTError ? e : new ChatGPTError("incomplete");
	} finally {
		await reader.cancel().catch(() => {});
	}
	if (!completed) throw new ChatGPTError("incomplete");
	return { model, text, firstMs, totalMs: now() - started };
}
