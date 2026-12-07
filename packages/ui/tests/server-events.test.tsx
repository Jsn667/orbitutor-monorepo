/**
 * THE NOTIFICATION CHANNEL'S CLIENT HALF (push-architecture S3,
 * 2026-10-02): one EventSource per window fanned out through the hub.
 * The provider's ENTIRE effect body is wireSource(source, hub) — a plain
 * function — so these pins drive the real wiring with a fake source, no
 * React and no server: typed dispatch, resync-on-open, error isolation,
 * and close-stops-dispatch. The React glue around it (hooks/context) is
 * an adapter seam like lh:turn-state (untested by precedent).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createNotifyHub, openEventsChannel, wireSource, type EventSourceLike, type NotifySource } from "../src/components/server-events.tsx";

/** A source the test drives by hand — recordable, closable, honest. */
function fakeSource() {
	const events = new Map<string, Set<(data: string) => void>>();
	const opens = new Set<() => void>();
	const src: NotifySource & {
		push(name: string, payload: unknown): void;
		open(): void;
		closed: boolean;
	} = {
		closed: false,
		close() {
			this.closed = true;
		},
		onOpen(cb) {
			opens.add(cb);
		},
		onEvent(name, cb) {
			const set = events.get(name) ?? new Set();
			events.set(name, set);
			set.add(cb);
		},
		push(name, payload) {
			for (const cb of events.get(name) ?? []) cb(JSON.stringify(payload));
		},
		open() {
			for (const cb of opens) cb();
		},
	};
	return src;
}

describe("notify hub + wireSource (the client channel wiring)", () => {
	it("a named frame dispatches to the right subscriber with the parsed payload", () => {
		const hub = createNotifyHub();
		const src = fakeSource();
		wireSource(src, hub);
		const got: string[] = [];
		hub.subscribe("turn-started", (p) => got.push(p.chatId));
		hub.subscribe("turn-settled", (p) => got.push(`settled:${p.chatId}`));
		src.push("turn-started", { chatId: "chat_wire" });
		src.push("turn-settled", { chatId: "chat_wire" });
		src.push("jobs-changed", { chatId: "chat_wire" }); // no subscriber — no-op
		assert.deepEqual(got, ["chat_wire", "settled:chat_wire"]);
	});

	it("open fires resync (initial AND reconnect — EventSource's own retry exploited)", () => {
		const hub = createNotifyHub();
		const src = fakeSource();
		wireSource(src, hub);
		let resyncs = 0;
		hub.onResync(() => resyncs++);
		src.open();
		src.open(); // the reconnect case: same callback, fired again
		assert.equal(resyncs, 2);
	});

	it("a throwing handler never breaks its neighbors (the bus's isolation law)", () => {
		const hub = createNotifyHub();
		const src = fakeSource();
		wireSource(src, hub);
		hub.subscribe("chats-changed", () => {
			throw new Error("handler bug");
		});
		const got: number[] = [];
		hub.subscribe("chats-changed", () => got.push(1));
		src.push("chats-changed", {});
		assert.deepEqual(got, [1]);
	});

	it("an unparseable frame is dropped loudly, never half-fired", () => {
		const hub = createNotifyHub();
		const src = fakeSource();
		wireSource(src, hub);
		let calls = 0;
		hub.subscribe("activity-changed", () => calls++);
		// dispatch is the seam's own parser — feed it garbage directly
		hub.dispatch("activity-changed", "{not json");
		assert.equal(calls, 0);
	});

	it("unsubscribe stops delivery; close() (the disconnect) is wired through", () => {
		const hub = createNotifyHub();
		const src = fakeSource();
		const disconnect = wireSource(src, hub);
		let calls = 0;
		const off = hub.subscribe("chats-changed", () => calls++);
		src.push("chats-changed", {});
		off();
		src.push("chats-changed", {});
		assert.equal(calls, 1);
		assert.equal(src.closed, false, "connected until the provider unmounts");
		disconnect();
		assert.equal(src.closed, true, "the effect's cleanup closes the source");
	});
});

/** A fake EventSource per open: records listeners, emits by name. */
function fakeEventSources() {
	const created: Array<EventSourceLike & { url: string; closed: boolean; emit(name: string, data?: string): void; fireOpen(): void }> = [];
	const create = (url: string) => {
		const listeners = new Map<string, Array<(ev: Event) => void>>();
		const es = {
			url, closed: false, onopen: null as ((ev: Event) => unknown) | null,
			addEventListener(name: string, cb: (ev: Event) => void) { listeners.set(name, [...(listeners.get(name) ?? []), cb]); },
			close() { this.closed = true; },
			emit(name: string, data = "{}") { for (const cb of listeners.get(name) ?? []) cb({ data } as unknown as Event); },
			fireOpen() { es.onopen?.({} as Event); },
		};
		created.push(es);
		return es;
	};
	return { created, create };
}

describe("drain reconnect (hosted, user decision Wave 3)", () => {
	it("on `reconnect` the channel reopens at once (no backoff) and keeps every listener and the resync", () => {
		const { created, create } = fakeEventSources();
		const source = openEventsChannel(create);
		const hub = createNotifyHub();
		const seen: unknown[] = [];
		let resyncs = 0;
		hub.subscribe("chats-changed", (payload) => seen.push(payload));
		hub.onResync(() => resyncs++);
		wireSource(source, hub);
		assert.equal(created.length, 1);
		created[0]!.emit("reconnect");
		// Synchronous: no timer, no backoff.
		assert.equal(created.length, 2);
		assert.equal(created[0]!.closed, true);
		assert.equal(created[1]!.url, "/api/events");
		created[1]!.fireOpen();
		assert.equal(resyncs, 1, "the reopen resyncs consumers");
		created[1]!.emit("chats-changed", JSON.stringify({ n: 1 }));
		assert.deepEqual(seen, [{ n: 1 }]);
		created[1]!.emit("reconnect");
		assert.equal(created.length, 3, "every drain reconnects again");
	});

	it("after close, a late reconnect event opens nothing", () => {
		const { created, create } = fakeEventSources();
		const source = openEventsChannel(create);
		source.close();
		created[0]!.emit("reconnect");
		assert.equal(created.length, 1);
	});
});
