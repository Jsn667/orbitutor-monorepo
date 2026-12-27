import type { AssistantMessage, AssistantMessageEvent, StreamFunction } from "@earendil-works/pi-ai";
import { savedErrorText, savedProviderError } from "@orbitutor/core/provider-error-text";
import { cleanMessageErrors } from "@orbitutor/core/saved-errors";

/** The same stream, with a fixed text in place of the provider's own error. The
 *  lesson record, the page, the assistants, the plugins and the logs all read
 *  that text. `ownTexts` is for a stream whose errors are the app's own texts.
 *  It changes the message in place: other code finds a message by its identity. */
export function withSavedErrors(streamFn: StreamFunction, ownTexts = false): StreamFunction {
	const rule = ownTexts ? savedErrorText : savedProviderError;
	const clean = (message: AssistantMessage) => {
		// The text of guardErrors is already clean. A plain field takes its place.
		const text = message.errorMessage;
		delete message.errorMessage;
		if (text !== undefined) message.errorMessage = text;
		cleanMessageErrors(message, rule);
		return message;
	};
	return (model, context, options) => {
		const stream = streamFn(model, context, options);
		const events = stream[Symbol.asyncIterator].bind(stream);
		const result = stream.result.bind(stream);
		stream[Symbol.asyncIterator] = async function* (): AsyncGenerator<AssistantMessageEvent> {
			const guarded = new WeakSet<AssistantMessage>();
			for await (const event of { [Symbol.asyncIterator]: events }) {
				if ("partial" in event && !guarded.has(event.partial)) {
					guarded.add(event.partial);
					guardErrors(event.partial, rule);
				}
				if (event.type === "error") clean(event.error);
				if (event.type === "done") clean(event.message);
				yield event;
			}
		};
		stream.result = async () => clean(await result());
		return stream;
	};
}

/** The model library writes the raw error on the message that all events of a
 *  reply share, before the reader takes the earlier events. Thus each read of
 *  the message gives the fixed text, also when the error comes later. */
function guardErrors(message: AssistantMessage, rule: (text: string) => string): void {
	let raw = message.errorMessage;
	const saved = () => {
		if (raw === undefined) return undefined;
		const copy = { stopReason: message.stopReason, errorMessage: raw };
		cleanMessageErrors(copy, rule);
		return copy.errorMessage;
	};
	const define = () => Object.defineProperty(message, "errorMessage", {
		configurable: true,
		enumerable: raw !== undefined,
		get: saved,
		set(text: string | undefined) {
			// `+=` reads the fixed text first. Keep the raw text, so the cause stays.
			const before = saved();
			raw = raw !== undefined && before !== undefined && text?.startsWith(before) ? raw + text.slice(before.length) : text;
			define();
		},
	});
	define();
	Object.defineProperty(message, "diagnostics", { configurable: true, enumerable: false, get: () => undefined, set: () => {} });
}
