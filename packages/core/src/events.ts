/**
 * Live app notifications for turn, job, record and availability changes.
 * Consumers fetch authoritative state after a notification and refetch on
 * reconnect; notifications are not a durable replay log. The plugin-message
 * channel additionally carries plugin-scoped JSON data, with the same
 * live-only delivery limitation.
 *
 * Scope: a multi-user server installs `configureEventScope` so each emission
 * is stamped with the emitter's scope (its user), and its per-user channels
 * subscribe with a scope filter. Nothing configures it on the desktop or the
 * phone, where every listener receives every event as before.
 */

/** The core event vocabulary plus the namespaced plugin extension channel. */
export interface ServerEvents {
	/** A native conversation turn began server-side, including sends, wake
	 * turns and turns initiated from another window. */
	"turn-started": { chatId: string };
	/** A turn settled after turn persistence. Refetch the saved record; this
	 * does not mean asynchronous extraction or background work has completed. */
	"turn-settled": { chatId: string };
	/** A job record changed (dispatch, progress, settle, abort, recovery).
	 *  chatId when known — consumers that own one chat filter on it. */
	"jobs-changed": { chatId?: string };
	/** An extraction run changed phase (activity dock). */
	"activity-changed": Record<string, never>;
	/** The session list changed (create, delete, title). */
	"chats-changed": Record<string, never>;
	/** Source inventory, display names, or organizational folders changed. */
	"sources-changed": Record<string, never>;
	/** Web subscription state changed. No account or credential data on the bus. */
	"subscriptions-changed": Record<string, never>;
	/** A chat's record changed WITHOUT a turn (the silent dismissal write).
	 *  Same notify-then-fetch contract as the turn events: open views of
	 *  the chat refetch and adopt the durable record. */
	"record-changed": { chatId: string };
	/** Context compaction started or finished for this chat. While running is
	 * true, the server gates model interaction and the client disables related
	 * composer/dock submission. This is live state, not a persisted marker. */
	"compaction-changed": { chatId: string; running: boolean };
	/** A side conversation changed. Notify-then-fetch: open views refetch
	 *  GET /api/chats/:id/side-chats. Closing never deletes it. */
	"side-chats-changed": { chatId: string };
	/** Plugin availability/lifecycle changed; refetch installed packages. */
	"plugins-changed": Record<string, never>;
	/** Live-only, plugin-scoped notifications. Reconnect requires snapshot resync. */
	"plugin-message": { pluginId: string; topic: string; data?: unknown };
}

export type ServerEventType = keyof ServerEvents;

/** The vocabulary's runtime names — the client wires one listener per
 *  name (types are erased; this list is the single source of truth for
 *  what the SSE channel can carry). */
export const SERVER_EVENT_TYPES = [
	"turn-started",
	"turn-settled",
	"jobs-changed",
	"activity-changed",
	"chats-changed",
	"sources-changed",
	"subscriptions-changed",
	"record-changed",
	"compaction-changed",
	"side-chats-changed",
	"plugins-changed",
	"plugin-message",
] as const satisfies readonly ServerEventType[];

/** One notification: distribute over the vocabulary so narrowing `type`
 * actually narrows its payload (including plugin-scoped messages). */
export type ServerEvent<K extends ServerEventType = ServerEventType> = {
	[T in K]: { type: T } & ServerEvents[T];
}[K];

/** What `emit` stamps on a notification besides its payload. `scope` is the
 * value the configured scope resolver returned at emit time (see
 * `configureEventScope`); it is absent when no resolver is configured or the
 * resolver returned undefined. Kept out of the event object so the payload a
 * consumer serializes never changes. */
export interface EventMeta {
	readonly scope?: string;
}

export type ServerEventListener = (event: ServerEvent, meta: EventMeta) => void;

/** Returns the scope of the code that is emitting (for example the signed-in
 * user of a multi-user server), or undefined when it has none. */
export type EventScopeResolver = () => string | undefined;

export interface SubscribeOptions {
	/** Deliver only the events whose stamped scope passes this test. Omitted:
	 * every event, scoped or not. */
	scope?: (scope: string | undefined) => boolean;
}

interface LhEventsGlobal {
	__lhEventBus?: Set<ServerEventListener>;
	__lhEventScope?: EventScopeResolver;
}

const UNSCOPED: EventMeta = Object.freeze({});

/** The shared listener set — globalThis-backed so every Next module entry
 *  (and every layer) sees ONE bus. Ephemeral by design: a process restart
 *  drops the listeners with their connections; emitters never queue. */
function listeners(): Set<ServerEventListener> {
	const g = globalThis as typeof globalThis & LhEventsGlobal;
	return (g.__lhEventBus ??= new Set());
}

/** Install (or, with undefined, remove) the resolver `emit` stamps each
 * notification's scope from. globalThis-backed like the bus. Unconfigured
 * (the desktop and the phone), no event carries a scope. */
export function configureEventScope(resolver: EventScopeResolver | undefined): void {
	const g = globalThis as typeof globalThis & LhEventsGlobal;
	if (resolver) g.__lhEventScope = resolver;
	else delete g.__lhEventScope;
}

/** The scope `emit` would stamp right now. A resolver that throws yields
 * undefined: an unscoped event, which scope-filtered subscribers never get. */
export function currentEventScope(): string | undefined {
	const resolver = (globalThis as typeof globalThis & LhEventsGlobal).__lhEventScope;
	if (!resolver) return undefined;
	try {
		const scope = resolver();
		return typeof scope === "string" ? scope : undefined;
	} catch (err) {
		console.error("[events] scope resolver failed:", err);
		return undefined;
	}
}

/** Listen. Returns the unsubscribe function — the SSE route's cancel and
 *  any test cleanup call it; a dropped listener leaks nothing. With
 *  `options.scope`, only events whose stamped scope passes the test reach
 *  the listener. */
export function subscribe(listener: ServerEventListener, options?: SubscribeOptions): () => void {
	const set = listeners();
	const accepts = options?.scope;
	const entry: ServerEventListener = accepts
		? (event, meta) => {
			if (accepts(meta.scope)) listener(event, meta);
		}
		: listener;
	set.add(entry);
	return () => set.delete(entry);
}

/** Notify every listener. Zero subscribers is a no-op (no window open —
 *  the emission was for the stores' own bookkeeping anyway). One
 *  listener throwing must never break the others or the emitter: each
 *  call is isolated, the failure logged, the loop continues. The scope
 *  is resolved once per emission and stamped on the listener's `meta`. */
export function emit<K extends ServerEventType>(type: K, payload: ServerEvents[K]): void {
	// Snapshot: a listener that unsubscribes (or subscribes) mid-emit must
	// not mutate the set under iteration.
	const subscribers = [...listeners()];
	if (subscribers.length === 0) return;
	const scope = currentEventScope();
	const meta: EventMeta = scope === undefined ? UNSCOPED : Object.freeze({ scope });
	for (const listener of subscribers) {
		try {
			listener({ type, ...payload } as ServerEvent, meta);
		} catch (err) {
			console.error(`[events] listener failed on ${type}:`, err);
		}
	}
}
