import type { AssistantMessage, AssistantMessageEvent, StreamFunction } from "@earendil-works/pi-ai";
import { savedErrorText, savedProviderError } from "@orbitutor/core/provider-error-text";
import { cleanMessageErrors } from "@orbitutor/core/saved-errors";

/** The same stream, with a fixed text in place of the provider's own error. The
 *  lesson record, the page, the assistants, the plugins and the logs all read
 *  that text. `ownTexts` is for a stream whose errors are the app's own texts.
 *  It changes the message in place: other code finds a message by its identity. */
export function withSavedErrors(streamFn: StreamFunction, ownTexts = false): StreamFunction {
	const clean = (message: AssistantMessage) => {
		cleanMessageErrors(message, ownTexts || message.stopReason === "aborted" ? savedErrorText : savedProviderError);
		return message;
	};
	return (model, context, options) => {
		const stream = streamFn(model, context, options);
		const events = stream[Symbol.asyncIterator].bind(stream);
		const result = stream.result.bind(stream);
		stream[Symbol.asyncIterator] = async function* (): AsyncGenerator<AssistantMessageEvent> {
			for await (const event of { [Symbol.asyncIterator]: events }) {
				if ("partial" in event) delete event.partial.diagnostics;
				if (event.type === "error") clean(event.error);
				if (event.type === "done") clean(event.message);
				yield event;
			}
		};
		stream.result = async () => clean(await result());
		return stream;
	};
}
