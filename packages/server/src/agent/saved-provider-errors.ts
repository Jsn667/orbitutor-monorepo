import type { AssistantMessageEvent, StreamFunction } from "@earendil-works/pi-ai";
import { hideKeysInErrors } from "@orbitutor/core/provider-error-text";

/** The same stream, but its error text has no part of a key. The lesson record,
 *  the page, the assistants, the plugins and the logs all read that text.
 *  It changes the message in place: other code finds a message by its identity. */
export function withSavedErrors(streamFn: StreamFunction): StreamFunction {
	return (model, context, options) => {
		const stream = streamFn(model, context, options);
		const events = stream[Symbol.asyncIterator].bind(stream);
		const result = stream.result.bind(stream);
		stream[Symbol.asyncIterator] = async function* (): AsyncGenerator<AssistantMessageEvent> {
			for await (const event of { [Symbol.asyncIterator]: events }) {
				if (event.type === "error") hideKeysInErrors([event.error]);
				yield event;
			}
		};
		stream.result = async () => {
			const message = await result();
			hideKeysInErrors([message]);
			return message;
		};
		return stream;
	};
}
