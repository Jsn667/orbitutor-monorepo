/** A refusal because of a wrong clock is not final (ADR 0005, section 6). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { NotesSource } from "@orbitutor/core/contracts/graph";
import { graphHash, wireGraph, type Carried, type GraphLines, type RemovalList } from "@orbitutor/core/sync/graph-lines";
import { receiveGraph } from "@orbitutor/core/sync/graph-merge";
import { graphStateAfter, graphToSend, mustGetGraph, type GraphSyncState } from "@orbitutor/core/sync/graph-transfer";
import { wireDeletes } from "@orbitutor/core/sync/deletes";
import { correctNumbers, deleteVersion, familyHash, mergeFamily, nameHash, newFamily, renameVersion } from "@orbitutor/core/sync/lesson";
import { emptyOrganization, mergeOrganization, organizationHash, type SyncOrganization } from "@orbitutor/core/sync/organization";
import { parseFamily } from "@orbitutor/core/sync/parse";
import { mustSync, settledHashes, type SettledHashes } from "@orbitutor/core/sync/settled";
import type { DeviceKind, SyncFamily } from "@orbitutor/core/sync/types";
import { versionsToSend, wireVersion } from "@orbitutor/core/sync/version";
import { node } from "./helpers/sync-graph-world.ts";
import { clock, DAY_MS, iso, NOW, sent, thread, user, version } from "./helpers/sync-records.ts";

const L = "chat_mv27rrra_feff23b6";
const NOTE = "src_000000000001";
interface Side {
	lines: GraphLines;
	notes: Carried<NotesSource>[];
}
const side = (importedAt?: number): Side => ({
	lines: { nodes: importedAt === undefined ? [] : [node("n_000000000001", [{ chatId: NOTE, messageId: "" }])], chains: [], coverage: [], checkpoints: [] },
	notes: importedAt === undefined ? [] : [{ id: NOTE, filePath: "a.md", importedAt: iso(importedAt) } as NotesSource],
});
const none = { ids: [], notes: [] };
const take = (to: Side, body: unknown, from: DeviceKind, now: number, removed: RemovalList = none) => {
	const result = receiveGraph(sent(body), to, { from, carrier: "x", now, removed, familyOf: () => undefined });
	to.lines = result.lines;
	to.notes = result.notes;
	return result;
};
/** One graph sync. `phoneNow` and `computerNow` are the clocks. It gives the number of transfers. */
const sync = (phone: Side, computer: Side, state: GraphSyncState | null, phoneNow: number, computerNow: number, removed: RemovalList = none) => {
	const mine = wireGraph(phone.lines, phone.notes, undefined, "x");
	const none_ = () => undefined;
	const out = graphToSend(mine, state, none_, phoneNow);
	const skipped = out ? take(computer, out, "phone", computerNow, removed).skipped : [];
	const theirs = wireGraph(computer.lines, computer.notes, removed);
	const hash = graphHash(theirs);
	const got = mustGetGraph(state, hash, phoneNow) ? take(phone, theirs, "computer", phoneNow) : undefined;
	return { state: sent(graphStateAfter(mine, state, out, { skipped, hash, ...(got ? { got } : {}) }, none_, phoneNow)) as GraphSyncState, transfers: Number(out !== null) + Number(got !== undefined) };
};

describe("a note with a time in the future", () => {
	it("goes from the phone to the computer with its idea after that time, and tries one time on each day", () => {
		const [phone, computer] = [side(NOW + 2 * DAY_MS), side()];
		let { state } = sync(phone, computer, null, NOW, NOW);
		assert.deepEqual(state.skipped.map((line) => line.reason), ["future", "waiting"]);
		const transfers: number[] = [];
		for (const at of [0, 0, 0.6, 0.7, 1.6, 1.7, 5]) {
			const next = sync(phone, computer, state, NOW + at * DAY_MS, NOW + at * DAY_MS);
			state = next.state;
			transfers.push(next.transfers);
		}
		assert.deepEqual([computer.notes.length, computer.lines.nodes.length, state.skipped], [1, 1, []]);
		assert.deepEqual([transfers.slice(0, 2), transfers.at(-1)], [[0, 0], 0]);
		assert.ok(transfers[2]! > 0 && transfers[3] === 0, transfers.join());
	});
	it("goes from the computer to a phone after the clock of the phone is correct", () => {
		const [phone, computer] = [side(), side(NOW)];
		const first = sync(phone, computer, null, NOW - 2 * DAY_MS, NOW);
		assert.equal(phone.notes.length, 0);
		const same = sync(phone, computer, first.state, NOW - 2 * DAY_MS, NOW);
		assert.equal(same.transfers, 0);
		const { state } = sync(phone, computer, same.state, NOW, NOW);
		assert.equal(phone.notes.length, 1);
		assert.equal(state.triedOn, undefined);
		// The phone now also has the note in its own body, so it sends it one time.
		const last = sync(phone, computer, state, NOW, NOW);
		assert.equal(sync(phone, computer, last.state, NOW + 9 * DAY_MS, NOW + 9 * DAY_MS).transfers, 0);
	});
	it("the delete of a note also reaches a phone whose clock was wrong", () => {
		const phone = { ...side(), notes: side(NOW - 5 * DAY_MS).notes };
		const removed = { ids: [], notes: [{ id: NOTE, importedAt: iso(NOW) }] };
		const computer = side();
		const first = sync(phone, computer, null, NOW - 2 * DAY_MS, NOW, removed);
		assert.deepEqual([phone.notes.length, computer.notes.length], [1, 0]);
		sync(phone, computer, first.state, NOW, NOW, removed);
		assert.equal(phone.notes.length, 0);
	});
});

it("a time in the future in the list of another computer starts no download from this one", () => {
	const lists = { ids: [], notes: [{ id: NOTE, importedAt: iso(NOW + 9 * DAY_MS) }] };
	const early = (sentList: RemovalList, others: RemovalList) => take(side(), wireGraph(side().lines, [], sentList), "computer", NOW, others).early;
	assert.deepEqual([early(none, lists), early(lists, none)], [false, true]);
});

it("a change that arrives in the download travels up in the next sync", () => {
	// The computer continues the lesson. On the phone, the learner writes a side chat and then deletes the lesson.
	const base = newFamily(L, [version([user("a")])]);
	let computer = { ...base, versions: [version([user("a"), user("b")])] };
	let phone = { ...base, versions: [{ ...base.versions[0]!, sideChats: [thread("t1", "a", ["q1"])] }] };
	phone = deleteVersion(phone, phone.versions[0]!, "preserve-graph", "d1", clock("phone"));
	const hash = (family: SyncFamily) => `${familyHash(family)} ${nameHash(family)}`;
	const give = (from: SyncFamily, to: SyncFamily, kind: DeviceKind) =>
		mergeFamily(L, to, parseFamily(sent({ versions: versionsToSend(from).map((v) => wireVersion(v, kind)), deletes: wireDeletes(from) }), L, kind), { from: kind, carrier: kind, now: NOW }, () => []);
	let saved: SettledHashes | null = null;
	let transfers = 0;
	for (let i = 0; i < 5; i++) {
		if (!mustSync(hash(phone), hash(computer), saved, NOW)) continue;
		transfers++;
		const sentHash = hash(phone);
		const up = give(phone, computer, "phone");
		computer = up.family;
		const down = give(computer, phone, "computer");
		phone = down.family;
		saved = settledHashes({ sent: sentHash, received: hash(computer), early: up.early || down.early, now: NOW });
	}
	assert.deepEqual([transfers, computer.versions.map((v) => v.sideChats.map((chat) => chat.id)), hash(phone) === hash(computer)], [2, [["t1"]], true]);
});

describe("a name with a number in the future", () => {
	/** The apps correct their own numbers before each sync. */
	const step = (families: SyncFamily[], saved: SettledHashes | null, now: number, phoneNow = now): { saved: SettledHashes | null; ran: boolean } => {
		families[0] = correctNumbers(families[0]!, phoneNow);
		families[1] = correctNumbers(families[1]!, now);
		const hashes = () => families.map(nameHash) as [string, string];
		if (!mustSync(...hashes(), saved, phoneNow)) return { saved, ran: false };
		const [sentHash] = hashes();
		let early = false;
		for (const [from, to, kind, at] of [[0, 1, "phone", now], [1, 0, "computer", phoneNow]] as const) {
			const body = sent({ versions: families[from]!.versions.map((v) => wireVersion(v, kind)), deletes: [] });
			const result = mergeFamily(L, families[to]!, parseFamily(body, L, kind), { from: kind, carrier: kind, now: at }, () => []);
			families[to] = result.family;
			early ||= result.early;
		}
		return { saved: settledHashes({ sent: sentHash, received: hashes()[1], early, now: phoneNow }), ran: true };
	};
	it("arrives when the clock of the computer is there, with at most one try on each day", () => {
		const base = newFamily(L, [version([user("a")])]);
		const ahead = NOW + 1.5 * DAY_MS;
		const families = [{ ...base, versions: [renameVersion(base.versions[0]!, "new name", { now: ahead, device: "phone" })] }, base];
		const first = step(families, null, NOW, ahead);
		assert.notEqual(families[1]!.versions[0]!.name.value, "new name");
		assert.equal(step(families, first.saved, NOW, ahead).ran, false);
		const later = step(families, first.saved, NOW + 0.6 * DAY_MS);
		assert.equal(families[1]!.versions[0]!.name.value, "new name");
		assert.equal(step(families, later.saved, NOW + 30 * DAY_MS).ran, false);
	});
	it("only a refusal because of the time tries again", () => {
		const full = settledHashes({ sent: "a", received: "b", early: false, now: NOW });
		assert.deepEqual(full, { mine: "a", theirs: "b" });
		assert.equal(mustSync("a", "b", full, NOW + DAY_MS), false);
		const early = settledHashes({ sent: "a", received: "b", early: true, now: NOW });
		assert.deepEqual([mustSync("a", "b", early, NOW), mustSync("a", "b", early, NOW + DAY_MS), mustSync("a", "b", early, NOW - DAY_MS), mustSync("a", "a", early, NOW + DAY_MS)], [false, true, true, false]);
	});
	it("a folder also says that its time was refused", () => {
		const with_ = (change: number): SyncOrganization => ({ folders: [{ id: "folder_00000000-0000-0000-0000-000000000001", createdAt: iso(1), value: { name: "x", parentId: null, deleted: false }, change, by: "phone" }], placements: [] });
		const early = (change: number) => mergeOrganization(emptyOrganization(), with_(change), new Set(), { from: "phone", carrier: "p", now: NOW }).early;
		assert.deepEqual([early(NOW + DAY_MS), early(NOW + DAY_MS + 1)], [false, true]);
		const place = (change: number): SyncOrganization => ({ folders: [], placements: [{ id: NOTE, value: { folderId: null }, change, by: "phone" }] });
		assert.equal(mergeOrganization(emptyOrganization(), place(NOW + DAY_MS + 1), new Set(), { from: "phone", carrier: "p", now: NOW }).early, true);
		const base = newFamily(L, [version([user("a")])]);
		const moved = (change: number) => mergeFamily(L, base, { versions: [{ ...base.versions[0]!, folder: { value: null, change, by: "phone" } }], deletes: [] }, { from: "phone", carrier: "p", now: NOW }, () => []).early;
		assert.deepEqual([moved(NOW + DAY_MS), moved(NOW + DAY_MS + 1)], [false, true]);
		assert.equal(typeof organizationHash(with_(1)), "string");
	});
});
