/**
 * Who receives server events, and how long-lived SSE responses are wrapped
 * (HOOKS.md, group 4).
 *
 * Default (the desktop): GET /api/events delivers every event of the core
 * bus and pings every 25 s; the chat turn stream is returned as it is.
 *
 * An app serving several users installs a scope: each events subscriber
 * gets a filter (its user's events only) and a response wrapper (its own
 * pings, closing the stream on drain with a reconnect frame), and the turn
 * stream gets the same wrapper.
 */
import type { EventMeta, ServerEvent } from "@orbitutor/core/events";
import { hook } from "../lib/hook.ts";

/** One GET /api/events subscriber of an installed scope. */
export interface EventSubscriber {
	/** Whether this subscriber receives `event`. */
	accepts(event: ServerEvent, meta: EventMeta): boolean;
	/** Wrap the SSE response (it then sends no 25 s ping of its own). */
	respond(response: Response): Response;
}

export interface StreamScope {
	/** The subscriber for a new events stream, or undefined for the default
	 *  (every event, a 25 s ping). Called before the stream exists; may throw
	 *  (no request context: fail closed). */
	eventSubscriber(): EventSubscriber | undefined;
	/** Wrap the chat turn stream response (GET /api/chats/[id]/stream). */
	turnStream(response: Response): Response;
}

export const desktopStreamScope: StreamScope = {
	eventSubscriber: () => undefined,
	turnStream: (response) => response,
};

const scope = hook<StreamScope>("stream-scope", desktopStreamScope);

/** Install (or with `undefined` remove) the app's stream scope. */
export function configureStreamScope(value: StreamScope | undefined): void {
	scope.set(value);
}

/** The subscriber of a new events stream (see StreamScope.eventSubscriber). */
export function eventSubscriber(): EventSubscriber | undefined {
	return scope.get().eventSubscriber();
}

/** The chat turn stream as the installed scope wraps it. */
export function turnStreamResponse(response: Response): Response {
	return scope.get().turnStream(response);
}
