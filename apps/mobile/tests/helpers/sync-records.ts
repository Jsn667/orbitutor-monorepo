/** Small records for the tests of the two-way sync (ADR 0005). */
import type { LhMessage } from "@/lib/shared";
import type { DeleteRecord, SyncVersion } from "@orbitutor/core/sync/index";

import type { makeTestStore } from "./local-store";

export type TestStore = ReturnType<typeof makeTestStore>;

/** The clock of the test store starts one hour before. */
export const NOW = Date.parse("2026-11-23T11:00:00.000Z");
export const DAY = 24 * 60 * 60 * 1000;
export const iso = (at: number): string => new Date(at).toISOString();
export const FAMILY = "chat_abcdef12_00000001";
export const OTHER = "chat_abcdef12_00000002";
export const MAC = { carrier: "mac-1", now: NOW };
export const MAC_2 = { carrier: "mac-2", now: NOW };

export const user = (id: string, extra: object = {}): LhMessage =>
	({
		id,
		role: "user",
		content: `text ${id}`,
		timestamp: NOW - 1000,
		...extra,
	}) as unknown as LhMessage;
export const failed = (id: string): LhMessage =>
	({
		id,
		role: "assistant",
		content: [],
		stopReason: "error",
		errorMessage: "The provider stopped the reply because of an error. Try again.",
		timestamp: NOW - 1000,
	}) as unknown as LhMessage;
export const users = (...ids: string[]): LhMessage[] => ids.map((id) => user(id));

export const version = (messages: LhMessage[], extra: Partial<SyncVersion> = {}): SyncVersion => ({
	messages,
	name: { value: "From the Mac", change: 5, by: "computer" },
	folder: { value: null, change: 0, by: "computer" },
	createdAt: iso(NOW - DAY),
	updatedAt: iso(NOW - 1000),
	turns: [],
	extractions: [],
	sideChats: [],
	...extra,
});
export const body = (versions: SyncVersion[], deletes: object[] = []) =>
	JSON.parse(JSON.stringify({ versions, deletes })) as unknown;
export const deleteOf = (
	family: string,
	messageIds: string[],
	extra: Partial<DeleteRecord> = {},
) => ({
	id: `del_${messageIds.join("_")}`,
	family,
	messageIds,
	mode: "preserve-graph" as const,
	cancelled: false,
	...extra,
});
export const turn = (id: string, messageId: string) => ({
	id,
	messageId,
	at: iso(NOW - 1000),
	model: "test",
	steps: [],
});
export const thread = (id: string, messageId: string, texts: string[]) => ({
	id,
	anchor: { messageId, partId: `${messageId}-t0`, blockIndex: 0, blockText: "block" },
	open: true,
	createdAt: iso(NOW - 1000),
	messages: texts.map((text) => ({ id: text, role: "user" as const, text, at: iso(NOW - 1000) })),
});

export function familyOf(store: TestStore, id = FAMILY) {
	const read = store.sync.families.read(id);
	if (read.state !== "ok") throw new Error(`The family is ${read.state}`);
	return read.family;
}
export const idsOf = (messages: readonly LhMessage[]): string =>
	messages.map((m) => m.id).join(" ");
/** The tables of the store, to see that nothing changed. */
export const dump = (store: TestStore) =>
	store.db
		.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
		.map(({ name }) => [name, store.db.all(`SELECT * FROM ${name}`)]);
