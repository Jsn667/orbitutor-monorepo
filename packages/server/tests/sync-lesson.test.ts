/**
 * The rules of the lessons, the deletes, the Trash and the names (ADR 0005,
 * sections 2, 3, 4 and 6), one at a time. `sync-lesson-model.test.ts` proves
 * them together, in random runs.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { emptyTrash, isDeleted, isNewTrashDay, markHeld, newDelete, passTrashDay, startTrashDays, trashKey, unionDeletes, wireDeletes } from "@orbitutor/core/sync/deletes";
import { copyId } from "@orbitutor/core/sync/ids";
import type { ImageBytes } from "@orbitutor/core/sync/images";
import {
	compareNumbered,
	correctNumbers,
	deleteVersion,
	familyHash,
	mergeFamily,
	moveVersion,
	nameHash,
	newFamily,
	nextChange,
	receivedNumber,
	recordsOf,
	renameVersion,
	restoreVersion,
	settleFamily,
} from "@orbitutor/core/sync/lesson";
import { SYNC_LIMITS } from "@orbitutor/core/sync/limits";
import { planOf } from "@orbitutor/core/sync/plan";
import type { DeleteRecord, DeviceKind, SyncFamily, SyncVersion, WireDelete } from "@orbitutor/core/sync/types";
import { comparedOf, isMachineEntry, isStartOf, messagesHash, unionInOrder, versionOfRecord, wireVersion } from "@orbitutor/core/sync/version";
import { clock, custom, DAY_MS, extraction, failed, goldenLessons, idsOf, iso, NOW, reply, result, summary, thread, turn, user, version } from "./helpers/sync-records.ts";

const L = "chat_mv27rrra_feff23b6";
const users = (ids: string, extra: object = {}): LhMessage[] => ids.split(" ").map((id) => user(id, extra));
const lesson = (ids: string, extra: Partial<SyncVersion> = {}) => version(users(ids), extra);
const family = (...versions: SyncVersion[]): SyncFamily => newFamily(L, versions);
const merge = (mine: SyncFamily | null, versions: SyncVersion[], deletes: WireDelete[] = [], device: DeviceKind = "computer", now = NOW) =>
	mergeFamily(L, mine, { versions, deletes }, { from: device === "phone" ? "computer" : "phone", carrier: "other", now }, () => []);
const merged = (...args: Parameters<typeof merge>): SyncFamily => merge(...args).family;
const otherText = (f: SyncFamily, id: string) => f.otherTexts.find((other) => other.message.id === id)?.message;
const lists = (f: SyncFamily) => f.versions.map(idsOf);
const record = (id: string, messageIds: string, extra: Partial<WireDelete> = {}): WireDelete => ({ id, family: L, messageIds: messageIds.split(" "), mode: "delete-nodes", cancelled: false, ...extra });
const saved = (record: WireDelete, heldIds = ""): DeleteRecord => ({ ...record, heldIds: heldIds.split(" ").filter(Boolean) });

describe("the comparison (section 2)", () => {
	it("a failed or stopped reply with no text, a handoff, a plan block and a dismissal are machine entries", () => {
		for (const m of [failed("a"), reply("a", [], "aborted"), reply("a", [{ type: "thinking", thinking: "x" }], "error"), custom("a", "probe-handoff", "x"), custom("a", "plan-block", ""), custom("a", "problem-dismissed", "")]) assert.equal(isMachineEntry(m), true, JSON.stringify(m));
	});
	it("a reply with text, a question of the learner and the result of a job are real messages", () => {
		for (const m of [reply("a"), reply("a", [{ type: "text", text: "half" }], "error"), reply("a", [], "stop"), user("a"), custom("a", "subagent-steer", "x"), custom("a", "practice-next", "x"), result("a", "c", "t", "x")]) assert.equal(isMachineEntry(m), false, JSON.stringify(m));
	});
	it("counts the machine entries only at the end, and no summary at any place", () => {
		assert.deepEqual(comparedOf([user("a"), summary("c"), failed("f"), user("b"), failed("g"), summary("d"), failed("h")]), { ids: ["a", "f", "b", "g", "h"], core: 3 });
		assert.deepEqual(comparedOf([failed("f")]), { ids: ["f"], core: 0 });
	});
	it("a start has all its real messages at the same places", () => {
		const of = (...m: LhMessage[]) => comparedOf(m);
		assert.equal(isStartOf(of(user("a"), failed("f")), of(user("a"), user("b"))), true);
		assert.equal(isStartOf(of(user("a"), user("b")), of(user("a"), failed("f"))), false);
		assert.equal(isStartOf(of(user("a"), user("x")), of(user("a"), user("b"), user("c"))), false);
		assert.equal(isStartOf(of(user("a")), of(user("a"))), true);
	});
});

describe("the merge (section 2)", () => {
	it("takes a new lesson, and the longer version of a known lesson", () => {
		assert.deepEqual(lists(merged(null, [lesson("a b")])), ["a b"]);
		assert.deepEqual(lists(merged(family(lesson("a")), [lesson("a b")])), ["a b"]);
		assert.deepEqual(lists(merged(family(lesson("a b")), [lesson("a")])), ["a b"]);
	});
	it("an empty answer changes nothing", () => assert.deepEqual(lists(merged(family(lesson("a b")), [])), ["a b"]));
	it("keeps both versions of a conflict", () => assert.deepEqual(lists(merged(family(lesson("a b")), [lesson("a c")])).sort(), ["a b", "a c"]));
	it("a failed reply at the end makes no conflict", () => {
		assert.deepEqual(lists(merged(family(version([user("a"), failed("f")])), [lesson("a b")])), ["a b"]);
		assert.deepEqual(lists(merged(family(lesson("a b")), [version([user("a"), failed("f")])])), ["a b"]);
	});
	it("a repeated request changes nothing", () => {
		const first = merged(family(lesson("a b")), [lesson("a c")], [record("d", "a x")]);
		assert.deepEqual(merged(first, [lesson("a c")], [record("d", "a x")]), first);
	});
	it("names the messages that the device had already, also in the Trash", () => {
		const mine = deleteVersion(family(lesson("a t"), lesson("a b")), lesson("a t"), "delete-nodes", "d", clock());
		assert.deepEqual(merge(mine, [lesson("a b c"), lesson("a t u")]).knownIds.sort(), ["a", "b", "t"]);
	});

	describe("one message has one content", () => {
		const text = (f: SyncFamily | null, id: string) => f!.versions.flatMap((v) => v.messages).filter((m) => m.id === id).map((m) => (m as { content: unknown }).content);
		it("false text for a known message changes nothing, on each device", () => {
			for (const device of ["phone", "computer"] as const) {
				const next = merged(family(lesson("a")), [version([user("a", { content: "false" }), user("b")])], [], device);
				assert.deepEqual(text(next, "a"), ["text a"]);
				assert.deepEqual(otherText(next, "a"), user("a", { content: "false" }));
			}
		});
		it("the text of the Trash also counts as known", () => {
			const mine = deleteVersion(family(lesson("a")), lesson("a"), "delete-nodes", "d", clock());
			const next = merged(mine, [version([user("a", { content: "false" }), user("b")])]);
			assert.deepEqual(text(next, "a"), ["text a"]);
		});
		it("two contents in one request become the first one", () => {
			const next = merged(null, [version([user("a", { content: "one" }), user("b")]), version([user("a", { content: "two" }), user("c")])]);
			assert.deepEqual(text(next, "a"), ["one", "one"]);
			assert.equal((otherText(next, "a") as { content?: unknown }).content, "two");
		});
		it("false text that arrives first stays, and the lesson shows the first other text", () => {
			let next = merged(null, [version([user("a", { content: "false" })])]);
			assert.equal(next.otherTexts.length, 0);
			next = merged(next, [lesson("a b")]);
			next = merged(next, [version([user("a", { content: "third" }), user("b")])]);
			assert.deepEqual(text(next, "a"), ["false"]);
			assert.deepEqual(otherText(next, "a"), user("a"));
		});
		it("a false text cannot make a real message of a known failed reply", () => {
			const mine = family(version([user("a"), failed("f")]));
			assert.deepEqual(lists(merged(mine, [version([user("a"), reply("f")]), lesson("a b")])), ["a b"]);
		});
		it("the order of the fields and the invert switch are no difference", () => {
			const { id, ...rest } = user("a") as LhMessage & Record<string, unknown>;
			const steer = (ui?: object) => custom("s", "subagent-steer", "x", { jobId: "j", kind: "demo", toolCallId: "c", result: { title: "t" }, ...(ui ? { ui } : {}) });
			const next = merged(family(version([user("a"), steer({ inverted: true })])), [version([{ ...rest, id } as LhMessage, steer()])]);
			assert.equal(next.otherTexts.length, 0);
			assert.deepEqual((next.versions[0]!.messages[1] as { details: { ui?: unknown } }).details.ui, { inverted: true });
		});
	});

	describe("the parts of a lesson", () => {
		it("a side chat goes to each version that has its message", () => {
			const next = merged(family(lesson("a b", { sideChats: [thread("t", "a", ["q1"])] })), [lesson("a c", { sideChats: [thread("u", "c", ["q2"])] })]);
			assert.deepEqual(next.versions.map((v) => [idsOf(v), v.sideChats.map((t) => t.id)]).sort(), [["a b", ["t"]], ["a c", ["t", "u"]]]);
		});
		it("the messages of a side chat are a union, and an answer stays after its question", () => {
			const next = merged(family(lesson("a", { sideChats: [thread("t", "a", ["1", "2", "3"], { open: false })] })), [lesson("a", { sideChats: [thread("t", "a", ["1", "1b", "2", "4"])] })]);
			assert.deepEqual(next.versions[0]!.sideChats[0]!.messages.map((m) => m.id), ["1", "1b", "2", "4", "3"]);
			assert.equal(next.versions[0]!.sideChats[0]!.open, false);
		});
		it("the usage lines are a union by id and by start time", () => {
			const next = merged(family(lesson("a", { turns: [turn("1", "a")], extractions: [extraction(5)] })), [lesson("a b", { turns: [turn("1", "a"), turn("2", "b")], extractions: [extraction(5), extraction(6)] })]);
			assert.deepEqual(next.versions[0]!.turns.map((t) => t.id), ["1", "2"]);
			assert.deepEqual(next.versions[0]!.extractions.map((e) => e.startedAt), [5, 6]);
		});
		it("a line whose message is in no lesson goes to the first lesson", () => {
			const mine = family(version([user("a"), failed("f")], { turns: [turn("1", "f")], extractions: [extraction(5)] }));
			const next = merged(mine, [lesson("a b"), lesson("a c")]);
			assert.deepEqual(next.versions.map((v) => [v.turns.length, v.extractions.length]), [[1, 1], [0, 0]]);
		});
		it("a deleted version keeps its lines in the Trash, and gives none to another lesson", () => {
			const gone = lesson("a t", { turns: [turn("1", "t")], extractions: [extraction(5)], sideChats: [thread("s", "t", ["q"])] });
			const next = deleteVersion(family(gone, lesson("a b")), gone, "delete-nodes", "d", clock());
			const parts = (v: SyncVersion) => [v.turns.length, v.extractions.length, v.sideChats.length];
			assert.deepEqual(next.versions.map(parts), [[0, 0, 0]]);
			assert.deepEqual(next.trash.map((e) => parts(e.version)), [[1, 1, 1]]);
		});
		it("createdAt never changes, and updatedAt is the later one, but not in the future", () => {
			const mine = lesson("a", { createdAt: iso(5000), updatedAt: iso(NOW - 5000) });
			const at = (updatedAt: number) => merged(family(mine), [lesson("a b", { createdAt: iso(1), updatedAt: iso(updatedAt) })]).versions[0]!;
			assert.equal(at(NOW - 9000).createdAt, iso(5000));
			assert.deepEqual([NOW - 9000, NOW - 1, NOW + 5].map((time) => at(time).updatedAt), [NOW - 5000, NOW - 1, NOW].map(iso));
		});
		it("an own record with a bad time does not stop the merge", () => assert.equal(settleFamily(family(lesson("a", { updatedAt: "old" })), clock()).versions[0]!.updatedAt, "old"));
		it("keeps the kind and the source of a practice session", () => {
			const practice = { kind: "practice" as const, practiceSource: { lessonChatId: L, stepIds: ["s"] } };
			const { kind, practiceSource } = merged(null, [lesson("a", practice)]).versions[0]!;
			assert.deepEqual({ kind, practiceSource }, practice);
		});
		it("keeps the own pictures and adds the new ones", () => {
			const image = (data: string) => ({ mimeType: "image/png" as const, data, width: 1, height: 1 });
			const next = merged(family(lesson("a", { imageSnapshots: { x: image("mine") } })), [lesson("a", { imageSnapshots: { x: image(""), y: image("") } })]);
			assert.deepEqual(next.versions[0]!.imageSnapshots, { x: image("mine"), y: { ...image(""), carrier: "other" } });
		});
	});

	describe("the plan", () => {
		const plan = (title: string) => ({ version: 7, nodes: [{ id: "n", title }], edges: [] });
		const made = (id: string, title: string, extra: object = {}) => result(id, `c${id}`, "plan_init", "{}", { details: { ok: true, tree: plan(title) }, ...extra });
		it("comes from the last good result in the messages, on each device", () => {
			for (const device of ["phone", "computer"] as const) {
				const next = merged(family(lesson("a", { tree: plan("old") })), [version([user("a"), made("r1", "one"), made("r2", "two"), made("r3", "bad", { isError: true })], { tree: plan("false") })], [], device);
				assert.deepEqual(next.versions[0]!.tree, { ...plan("two"), version: 1 });
			}
		});
		it("with no good result the computer keeps its own plan, and never takes one", () => {
			assert.deepEqual(merged(family(lesson("a", { tree: plan("mine") })), [lesson("a b", { tree: plan("false") })]).versions[0]!.tree, plan("mine"));
			assert.equal(merged(null, [lesson("a", { tree: plan("false") })]).versions[0]!.tree, undefined);
		});
		it("the phone takes the plan of an old lesson from the computer", () => assert.deepEqual(merged(null, [lesson("a", { tree: plan("old") })], [], "phone").versions[0]!.tree, plan("old")));
		it("ignores a plan that is not correct or too large", () => {
			const nodes = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `n${i}`, title: "t" }));
			for (const tree of [undefined, null, 1, { nodes: 1, edges: [] }, { nodes: nodes(2), edges: [{ from: "n0", to: "n1" }, { from: "n1", to: "n0" }] }, { nodes: nodes(501), edges: [] }, { nodes: [null], edges: [] }, { nodes: nodes(1), edges: Array(2001).fill({ from: "n0", to: "n0" }) }, { nodes: [{ id: "n", title: "t", summary: 1 }], edges: [] }])
				assert.equal(planOf([result("r", "c", "plan_init", "{}", { details: { ok: true, tree } })]), null, JSON.stringify(tree)?.slice(0, 80));
			assert.equal(planOf([result("r", "c", "other", "{}", { details: { tree: plan("x") } })]), null);
			assert.equal(planOf([result("r", "c", "plan_init", "{}", { details: { tree: { nodes: nodes(500), edges: [] } } })])?.nodes.length, 500);
		});
	});

	describe("the summaries", () => {
		const place = (f: SyncFamily) => f.versions.map(idsOf);
		it("a received summary never arrives, and the own one stays at its place", () => {
			const mine = family(version([user("a"), user("b"), summary("mine"), user("c")]));
			assert.deepEqual(place(merged(mine, [version([user("a"), summary("false"), user("b"), user("c"), user("d")])])), ["a b mine c d"]);
			assert.equal(idsOf(wireVersion(mine.versions[0]!, "computer")), "a b c");
		});
		it("stays also after a failed reply that the longer version does not have", () => assert.deepEqual(place(merged(family(version([user("a"), failed("f"), summary("s")])), [lesson("a b")])), ["a s b"]));
		it("stays after its own failed reply when that reply is still in the lesson", () => assert.deepEqual(place(merged(family(version([user("a"), failed("f"), summary("s")])), [])), ["a f s"]));
		it("goes only to the versions that have all messages before it", () => {
			const mine = family(version([user("a"), summary("s1"), user("b"), summary("s2")]));
			assert.deepEqual(place(merged(mine, [lesson("a c")])).sort(), ["a s1 b s2", "a s1 c"]);
		});
		it("two summaries at one place keep their order, also before the first message", () => assert.deepEqual(place(merged(family(version([summary("s0"), user("a"), summary("s1"), summary("s2")])), [lesson("a b")])), ["s0 a s1 s2 b"]));
	});
});

describe("conflicts and record ids (section 3)", () => {
	const first = (...versions: LhMessage[][]) => idsOf(settleFamily(family(...versions.map((m) => version([user("s"), ...m]))), clock()).versions[0]);
	it("a message from a computer is before a message from a phone", () => assert.equal(first([user("p", { madeOn: "phone", timestamp: 1 })], [user("z", { timestamp: 9 })]), "s z"));
	it("then the earlier message is first, and no time is the time 0", () => {
		assert.equal(first([user("a", { timestamp: 9 })], [user("b", { timestamp: 8 })]), "s b");
		assert.equal(first([user("a", { timestamp: 9 })], [user("b", { timestamp: undefined })]), "s b");
	});
	it("then the smaller id is first", () => assert.equal(first([user("b")], [user("a")]), "s a"));
	it("only the first different message counts", () => assert.equal(first([user("a", { timestamp: 5 }), user("p", { timestamp: 1 })], [user("b", { timestamp: 4 }), user("q", { timestamp: 9 })]), "s b q"));

	it("the first version has the family id, and each copy has the hash of its first new message", () => {
		const records = recordsOf(family(lesson("s a"), lesson("s b x"), lesson("s b y")));
		assert.deepEqual(records.map(({ recordId, conflictOf }) => [recordId, conflictOf]), [[L, undefined], [copyId(L, "b"), L], [copyId(L, "y"), L]]);
	});
	it("a failed reply at the end does not give the id of a copy", () => {
		const records = recordsOf(family(lesson("a b c"), version([user("b"), failed("f")])));
		assert.notEqual(records[1]!.recordId, copyId(L, "f"));
	});
	it("a strange version with no new message also gets its own id", () => {
		const records = recordsOf(family(lesson("a b c"), lesson("b a"), lesson("c a")));
		assert.equal(new Set(records.map((r) => r.recordId)).size, 3);
		assert.equal(records.every((r, i) => i === 0 || /^fork_[0-9a-f]{32}$/.test(r.recordId)), true);
	});
	it("both devices calculate the same ids", () => {
		const [mine, theirs] = [lesson("s a"), version([user("s"), user("p", { madeOn: "phone" })])];
		const ids = (f: SyncFamily) => recordsOf(f).map((r) => [r.recordId, idsOf(r.version)]);
		assert.deepEqual(ids(merged(family(mine), [theirs])), ids(merged(family(theirs), [mine], [], "phone")));
	});
});

describe("deletes and the Trash (section 4)", () => {
	const remove = (f: SyncFamily, at = 0, id = "d") => deleteVersion(f, f.versions[at]!, "delete-nodes", id, clock());

	it("a delete record has the message ids without the machine entries, and no text", () => {
		const record = newDelete("d", L, [user("a"), summary("c"), user("b"), failed("f")], "preserve-graph");
		assert.deepEqual(wireDeletes({ deletes: [record] })[0], { id: "d", family: L, messageIds: ["a", "b"], mode: "preserve-graph", cancelled: false });
	});
	it("the deleted lesson goes to the Trash of this device, and its days start at once", () => {
		const next = remove(family(lesson("a b")));
		assert.deepEqual([next.versions.length, next.trash.map((e) => [idsOf(e.version), e.daysLeft])], [0, [["a b", 30]]]);
	});
	it("a delete from the other device waits for the notice", () => {
		const { family: next, movedToTrash } = merge(family(lesson("a")), [], [record("d", "a")]);
		assert.deepEqual(next!.trash.map((e) => e.daysLeft), [null]);
		assert.deepEqual(movedToTrash.map(idsOf), ["a"]);
		assert.deepEqual(merge(next, [], [record("d", "a")]).movedToTrash, []);
		assert.deepEqual(startTrashDays(next, new Set(next.trash.map((e) => trashKey(e.version)))).trash.map((e) => e.daysLeft), [30]);
	});
	it("a delete by the learner does not start the days of a lesson that waits for the notice", () => {
		const waiting = merged(family(lesson("s a"), lesson("s b"), lesson("s c")), [], [record("d", "s a")]);
		const next = remove(waiting, 0, "d2");
		assert.deepEqual(next.trash.map((e) => [idsOf(e.version), e.daysLeft]).sort(), [["s a", null], ["s b", 30]]);
		assert.deepEqual(next.versions.map(idsOf), ["s c"]);
		// A later merge keeps the days of each one, and names only the new one.
		const later = merge(next, [], [record("d3", "s c")]);
		assert.deepEqual(later.family!.trash.map((e) => [idsOf(e.version), e.daysLeft]).sort(), [["s a", null], ["s b", 30], ["s c", null]]);
		assert.deepEqual(later.movedToTrash.map(idsOf), ["s c"]);
	});
	it("a lesson with one more message stays, and it comes back on the first device", () => {
		assert.deepEqual(lists(merged(family(lesson("a b")), [], [record("d", "a")])), ["a b"]);
		const back = merged(remove(family(lesson("a"))), [lesson("a b")], [record("d", "a")]);
		assert.deepEqual([lists(back), back.trash.length], [["a b"], 0]);
	});
	it("a record covers a version with a failed reply at the end", () => assert.equal(merged(family(version([user("a"), failed("f")])), [], [record("d", "a")]).versions.length, 0));
	it("a received version that is deleted does not go to the Trash of this device", () => {
		const next = merged(family(lesson("a b")), [lesson("a c")], [record("d", "a c")]);
		assert.deepEqual([lists(next), next.trash.length], [["a b"], 0]);
	});
	it("keeps the records of a family that it does not know, as a family with no versions", () => {
		const { family: next, movedToTrash } = merge(null, [], [record("d", "a")]);
		assert.deepEqual([next.versions, next.trash, movedToTrash, next.deletes], [[], [], [], [{ ...saved(record("d", "a")), carrier: "other" }]]);
		assert.deepEqual(lists(merged(next, [lesson("a")])), []);
	});

	it("in a known record only `cancelled` changes, and only to true", () => {
		const mine = [newDelete("d", L, users("a"), "delete-nodes")];
		const union = (records: DeleteRecord[], ...received: WireDelete[]) => unionDeletes(records, received, "p", [], []);
		assert.deepEqual(union(mine, record("d", "a")), mine);
		assert.deepEqual(union(mine, record("d", "a", { cancelled: true })), [{ ...mine[0], cancelled: true, applied: true }]);
		assert.equal(union([{ ...mine[0]!, cancelled: true }], record("d", "a"))[0]!.cancelled, true);
		// With other messages or another mode it is another record, also with the same id.
		assert.deepEqual(union(mine, record("d", "x"), record("d", "a", { mode: "preserve-graph" })).map((r) => [r.messageIds, r.mode, r.carrier]), [[["a"], "delete-nodes", undefined], [["x"], "delete-nodes", "p"], [["a"], "preserve-graph", "p"]]);
	});
	it("a cancelled record deletes nothing", () => assert.equal(isDeleted(["a"], [saved(record("d", "a", { cancelled: true }), "a")]), false));
	it("a record saves the messages of the versions that it moved on this device, and no others", () => {
		const held = (heldIds: string, ...versions: SyncVersion[]) => markHeld([saved(record("d", "a b x"), heldIds)], versions)[0]!.heldIds;
		assert.deepEqual(held("", lesson("a")), ["a"]);
		assert.deepEqual(held("", lesson("a b c"), lesson("b")), ["b"]);
		assert.deepEqual(held("", lesson("a b c")), []);
		assert.deepEqual(held("a"), ["a"]);
		assert.deepEqual(held("a", lesson("b")), ["a", "b"]);
		assert.deepEqual(merged(family(lesson("a")), [lesson("a b")], [record("d", "a b x")]).deletes[0]!.heldIds, ["a"]);
	});

	it("restore cancels each record that covers the version, and only these", () => {
		let f = remove(family(lesson("a b")));
		f = merged(f, [], [record("e", "a b c"), record("x", "a z")]);
		const next = restoreVersion(f, f.trash[0]!.version, clock());
		assert.deepEqual([lists(next), next.trash.length], [["a b"], 0]);
		assert.deepEqual(next.deletes.map((r) => [r.id, r.cancelled]), [["d", true], ["e", true], ["x", false]]);
	});
	it("a restore goes to the other device, and a later delete works again", () => {
		const other = merged(remove(family(lesson("a"))), [], [record("d", "a", { cancelled: true })]);
		assert.deepEqual(lists(other), ["a"]);
		assert.equal(remove(other, 0, "d2").versions.length, 0);
	});

	it("counts only the days after the notice, and the version then leaves the Trash", () => {
		let f = remove(family(lesson("a")));
		for (let day = 1; day < 30; day++) f = passTrashDay(f).family;
		assert.deepEqual(f.trash.map((e) => e.daysLeft), [1]);
		const { family: next, left } = passTrashDay(f);
		assert.deepEqual([next.trash.length, left.map(idsOf), next.deletes.length], [0, ["a"], 1]);
		const waiting = merged(family(lesson("a")), [], [record("d", "a")]);
		assert.deepEqual(passTrashDay(waiting), { family: waiting, left: [] });
	});
	it("a day counts one time, also when the clock jumps back", () => {
		assert.equal(isNewTrashDay("2026-12-27", null), true);
		assert.equal(isNewTrashDay("2026-12-27", "2026-12-26"), true);
		assert.equal(isNewTrashDay("2026-12-27", "2026-12-27"), false);
		assert.equal(isNewTrashDay("2026-12-26", "2026-12-27"), false);
	});
	it("after the Trash is empty, the lesson does not come back", () => {
		const { family: f, left } = emptyTrash(remove(family(lesson("a"))));
		assert.deepEqual(left.map(idsOf), ["a"]);
		assert.deepEqual([f.trash.length, lists(merged(f, [lesson("a")]))], [0, []]);
	});
	it("the Trash keeps only the longest version", () => {
		const f = merged(remove(family(lesson("a b"))), [], [record("e", "a b c")]);
		assert.deepEqual(settleFamily({ ...f, versions: [lesson("a")] }, clock()).trash.map((e) => idsOf(e.version)), ["a b"]);
	});
});

describe("names and folders (section 6)", () => {
	const named = (value: string, change: number, by: DeviceKind = "phone") => ({ name: { value, change, by } });
	it("the higher number wins, then the computer, then the later text", () => {
		const n = (value: string, change: number, by: DeviceKind) => ({ value, change, by });
		assert.ok(compareNumbered(n("a", 2, "phone"), n("b", 1, "computer")) > 0);
		assert.ok(compareNumbered(n("a", 1, "computer"), n("b", 1, "phone")) > 0);
		assert.ok(compareNumbered(n("a", 1, "phone"), n("b", 1, "computer")) < 0);
		assert.ok(compareNumbered(n("b", 1, "phone"), n("a", 1, "phone")) > 0);
		assert.equal(compareNumbered(n("a", 1, "phone"), n("a", 1, "phone")), 0);
	});
	it("a new name gets the time, or the last number plus 1", () => {
		assert.equal(nextChange(0, NOW), NOW);
		assert.equal(nextChange(NOW + 5, NOW), NOW + 6);
		assert.equal(nextChange(NOW, NOW), NOW + 1);
		assert.equal(nextChange(Number.MAX_SAFE_INTEGER, NOW), NOW);
	});
	it("refuses only the number: a wrong number counts as 0", () => {
		const change = (value: unknown) => receivedNumber({ value: "x", change: value as number, by: "phone" }, NOW).change;
		for (const bad of [2 ** 53, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "5", null, undefined, NOW + DAY_MS + 1]) assert.equal(change(bad), 0, String(bad));
		for (const good of [0, 5, NOW, NOW + DAY_MS - 1, NOW + DAY_MS]) assert.equal(change(good), good);
	});
	it("the next name of the learner wins against each wrong number", () => {
		for (const bad of [2 ** 53, -1, 1.5, Number.NaN, NOW + DAY_MS + 1]) {
			const mine = merged(family(lesson("a")), [lesson("a", named("false", bad))]);
			assert.equal(mine.versions[0]!.name.value, "Lesson");
			const next = { ...mine, versions: [renameVersion(mine.versions[0]!, "real", clock())] };
			assert.equal(merged(next, [lesson("a", named("false", bad))]).versions[0]!.name.value, "real");
		}
	});
	it("a device corrects its own wrong numbers, also in the Trash", () => {
		const wrong = lesson("a", { ...named("x", NOW + DAY_MS + 1), folder: { value: null, change: -1, by: "phone" } });
		const f = correctNumbers({ ...family(wrong, lesson("b", named("y", 5))), trash: [{ version: wrong, daysLeft: 1 }] }, NOW);
		assert.deepEqual([...f.versions, f.trash[0]!.version].map((v) => [v.name.change, v.folder.change]), [[NOW, NOW], [5, 0], [NOW, NOW]]);
		assert.equal(merged(family(wrong), []).versions[0]!.name.change, NOW);
	});
	it("a longer version takes the newest name and folder of the versions that it continues", () => {
		const next = merged(family(lesson("a", { ...named("new", 9), folder: { value: "f1", change: 1, by: "phone" } })), [lesson("a b", { ...named("old", 3), folder: { value: "f2", change: 2, by: "phone" } })]);
		assert.deepEqual([next.versions[0]!.name.value, next.versions[0]!.folder.value], ["new", "f2"]);
	});
	it("a name does not go to the other version of a conflict", () => {
		const next = merged(family(lesson("a b", named("mine", 9))), [lesson("a c", named("theirs", 3))]);
		assert.deepEqual(next.versions.map((v) => [idsOf(v), v.name.value]), [["a b", "mine"], ["a c", "theirs"]]);
	});
	it("a rename and a move get the device and a new number", () => {
		assert.deepEqual(renameVersion(lesson("a"), "n", clock("phone")).name, { value: "n", change: NOW, by: "phone" });
		assert.deepEqual(moveVersion(lesson("a", { folder: { value: null, change: NOW + 7, by: "phone" } }), "f", clock()).folder, { value: "f", change: NOW + 8, by: "computer" });
	});
});

describe("the family hash (section 1)", () => {
	const base = () => family(lesson("a b", { sideChats: [thread("t", "a", ["1", "2"])], turns: [turn("1", "a"), turn("2", "b")], extractions: [extraction(1), extraction(2)] }), lesson("a c"));
	const changed = (change: (v: SyncVersion) => Partial<SyncVersion>) => {
		const f = base();
		return { ...f, versions: [{ ...f.versions[0]!, ...change(f.versions[0]!) }, f.versions[1]!] };
	};
	it("changes with a message, a side chat, a side message, a turn, an extraction and a delete record", () => {
		const hash = familyHash(base());
		const others: SyncFamily[] = [
			changed((v) => ({ messages: [...v.messages, user("z")] })),
			changed((v) => ({ messages: [...v.messages, failed("y")] })),
			changed((v) => ({ sideChats: [...v.sideChats, thread("u", "a", [])] })),
			changed(() => ({ sideChats: [thread("t", "a", ["1", "2", "3"])] })),
			changed((v) => ({ turns: [...v.turns, turn("3", "a")] })),
			changed((v) => ({ extractions: [...v.extractions, extraction(3)] })),
			{ ...base(), deletes: [saved(record("d", "x"))] },
			{ ...base(), deletes: [saved(record("d", "y"))] },
			{ ...base(), deletes: [saved(record("d", "x", { mode: "preserve-graph" }))] },
			{ ...base(), deletes: [saved(record("d", "x", { cancelled: true }))] },
		];
		assert.equal(new Set([hash, ...others.map(familyHash)]).size, others.length + 1);
	});
	it("does not change with another order, a summary, a name, a time, the Trash or a text", () => {
		const hash = familyHash(base());
		const f = base();
		assert.equal(familyHash({ ...f, versions: [...f.versions].reverse() }), hash);
		assert.equal(familyHash(changed((v) => ({ turns: [...v.turns].reverse(), extractions: [...v.extractions].reverse(), sideChats: [thread("t", "a", ["2", "1"])] }))), hash);
		assert.equal(familyHash(changed((v) => ({ messages: [...v.messages, summary("s")], updatedAt: iso(1), name: { value: "other", change: 5, by: "phone" } }))), hash);
		const deletes = [saved(record("d", "x")), saved(record("e", "y"))];
		assert.equal(familyHash({ ...f, deletes }), familyHash({ ...f, deletes: [{ ...deletes[1]!, heldIds: ["y"], carrier: "p" }, deletes[0]!] }));
	});
	it("two different names change only the name hash, and the order does not matter", () => {
		const f = base();
		const renamed = changed((v) => ({ name: renameVersion(v, "new", clock()).name }));
		assert.equal(familyHash(renamed), familyHash(f));
		assert.notEqual(nameHash(renamed), nameHash(f));
		assert.equal(nameHash({ versions: [...f.versions].reverse() }), nameHash(f));
	});
	it("the hash of the messages sees the texts, but not the order of the fields or the raw error of a provider", () => {
		const { id, ...rest } = user("a") as LhMessage & Record<string, unknown>;
		assert.equal(messagesHash([user("a")]), messagesHash([{ ...rest, id } as LhMessage, summary("s")]));
		assert.notEqual(messagesHash([user("a")]), messagesHash([user("a", { content: "x" })]));
		const raw = { ...failed("f"), errorMessage: "401 invalid x-api-key sk-ant-123456" } as LhMessage;
		const [wire] = wireVersion(version([raw]), "computer").messages as [LhMessage & { errorMessage: string }];
		assert.equal(wire.errorMessage.includes("sk-ant"), false);
		assert.equal(messagesHash([raw]), messagesHash([wire]));
		assert.equal((raw as { errorMessage?: string }).errorMessage, "401 invalid x-api-key sk-ant-123456");
	});
});

describe("what travels", () => {
	it("has no bytes of a picture, no plan of a phone and no error text of a side chat", () => {
		const data = Buffer.from("png").toString("base64");
		const v = lesson("a", {
			messages: [user("a", { content: [{ type: "image", mimeType: "image/png", data }] })],
			tree: { version: 1, nodes: [{ id: "n", title: "t" }], edges: [] },
			imageSnapshots: { x: { mimeType: "image/png", data, width: 1, height: 1 } },
			sideChats: [thread("t", "a", ["1"], { messages: [{ id: "1", role: "assistant", text: "", at: iso(1), error: "401 invalid x-api-key sk-ant-123456" }] })],
		});
		const images = new Map<string, ImageBytes>();
		const wire = wireVersion(v, "phone", images);
		assert.equal(JSON.stringify(wire).includes(data), false);
		assert.equal(JSON.stringify(wire).includes("sk-ant"), false);
		assert.equal([...images.values()].every((image) => image.data === data && image.mimeType === "image/png"), true);
		assert.deepEqual([...images.keys()].includes("x"), true);
		assert.equal(images.size, 2);
		assert.equal(wire.tree, undefined);
		assert.deepEqual(wireVersion(v, "computer").tree, v.tree);
		assert.equal(v.sideChats[0]!.messages[0]!.error, "401 invalid x-api-key sk-ant-123456");
	});
	it("a golden lesson becomes a version and stays complete", () => {
		for (const lesson of goldenLessons()) {
			const v = versionOfRecord(lesson, { value: lesson.title, change: 0, by: "computer" }, { value: null, change: 0, by: "computer" }, {});
			const next = settleFamily(newFamily(lesson.id, [v]), clock()).versions[0]!;
			assert.deepEqual(next.messages, lesson.messages);
			assert.deepEqual([next.turns, next.createdAt, next.updatedAt, next.kind, next.practiceSource], [lesson.turns ?? [], lesson.createdAt, lesson.updatedAt, lesson.kind, lesson.practiceSource]);
		}
	});
});

it("puts new items after the item that they follow", () => {
	const union = (a: string, b: string) => unionInOrder([...a], [...b], (x) => x).join("");
	assert.deepEqual([union("ac", "abc"), union("ab", "xab"), union("", "ab"), union("ab", ""), union("ab", "cd"), union("ab", "bcad"), union("abc", "abxbx")], ["abc", "xab", "ab", "ab", "abcd", "adbc", "abxc"]);
});
