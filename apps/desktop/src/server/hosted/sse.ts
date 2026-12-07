/**
 * Hosted SSE streams (WS14; spike docs/web-app/spikes/ws03-fly-replay.md):
 * a `: ping` comment every 15 s keeps Fly's proxy from idling the socket
 * out, and every open stream is registered with the drain (shutdown.ts
 * `registerSseClient`) so a SIGTERM closes it and the client reconnects to
 * the user's new owner. Before that close the drain writes
 * `event: reconnect\ndata: {}\n\n` (user decision, Wave 3): the client
 * reconnects at once, with no backoff and no error UI. An open stream also keeps the user from idle
 * eviction.
 */
import { desktopStreamScope, type StreamScope } from "@orbitutor/server/server/stream-scope.ts";
import { deliverableTo, ensureHostedEventScope } from "./event-scope.ts";
import { isHosted } from "./mode.ts";
import { registerSseClient } from "./shutdown.ts";
import { requireUser } from "./user-context.ts";

export const HOSTED_SSE_PING_MS = 15_000;
const PING = new TextEncoder().encode(": ping\n\n");
/** The drain's last frame before it closes a stream. */
export const RECONNECT_FRAME = "event: reconnect\ndata: {}\n\n";
const RECONNECT = new TextEncoder().encode(RECONNECT_FRAME);

/** Wrap an SSE response for hosted mode: same status and headers, the same
 * frames, plus pings, ended by the drain. Cancelling the wrapper cancels the
 * source (for the turn stream that detaches the view; the turn runs on). */
export function hostedSseResponse(userId: string, response: Response): Response {
	const source = response.body;
	if (!source) return response;
	const reader = source.getReader();
	let finish: (() => void) | undefined;
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let ended = false;
			const end = (closeOutput: boolean) => {
				if (ended) return;
				ended = true;
				clearInterval(timer);
				unregister();
				reader.cancel().catch(() => undefined);
				if (closeOutput) {
					try { controller.close(); } catch { /* already closed or cancelled */ }
				}
			};
			finish = () => end(false);
			// The drain: tell the client to reconnect, then close.
			const unregister = registerSseClient(userId, () => {
				if (!ended) {
					try { controller.enqueue(RECONNECT); } catch { /* the reader is gone */ }
				}
				end(true);
			});
			const timer = setInterval(() => {
				try { controller.enqueue(PING); } catch { end(false); }
			}, HOSTED_SSE_PING_MS);
			timer.unref?.();
			void (async () => {
				try {
					for (;;) {
						const { done, value } = await reader.read();
						if (done || ended) break;
						controller.enqueue(value);
					}
				} catch {
					/* the source failed or the reader went away */
				}
				end(true);
			})();
		},
		cancel() {
			finish?.();
		},
	});
	return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** The chat turn stream (GET /api/chats/[id]/stream): unchanged on desktop,
 * wrapped for the current user when hosted. */
export function turnStreamResponse(response: Response): Response {
	return isHosted() ? hostedSseResponse(requireUser().userId, response) : response;
}

/** The stream scope hooks.ts installs in the server package
 * (`configureStreamScope`, packages/server/HOOKS.md). Hosted: GET
 * /api/events delivers only the signed-in user's events (event-scope.ts),
 * with 15 s pings and the drain's reconnect; no user context throws before
 * any stream exists. Desktop: the package default. */
export const hostedStreamScope: StreamScope = {
	eventSubscriber() {
		if (!isHosted()) return desktopStreamScope.eventSubscriber();
		const { userId } = requireUser();
		ensureHostedEventScope();
		return {
			accepts: (event, meta) => deliverableTo(userId, event, meta),
			respond: (response) => hostedSseResponse(userId, response),
		};
	},
	turnStream: turnStreamResponse,
};
