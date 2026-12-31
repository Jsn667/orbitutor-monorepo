/** Folders, places of notes, practice results and study counts (ADR 0005, section 6). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { dueStepViews, lessonOf } from "@orbitutor/core/practice-due";
import { parsePracticeEvent, replayLedger, serializePracticeEvent, stepKey, type PracticeEvent, type ReviewEvent } from "@orbitutor/core/practice-ledger";
import { studySummary } from "@orbitutor/core/study-summary";
import { copyId } from "@orbitutor/core/sync/ids";
import { deleteVersion, newFamily, restoreVersion } from "@orbitutor/core/sync/lesson";
import { SYNC_LIMITS } from "@orbitutor/core/sync/limits";
import { emptyOrganization, mergeOrganization, organizationHash, shownFolders, shownOrganization, wireOrganization, type FolderState, type SyncFolder, type SyncOrganization } from "@orbitutor/core/sync/organization";
import { countedEvents, newCompletedLines, newLedgerLines, newReviewLines, parseLedger, wireLedger } from "@orbitutor/core/sync/practice";
import type { DeviceKind } from "@orbitutor/core/sync/types";
import { random } from "./helpers/sync-random.ts";
import { call, clock, DAY_MS, iso, NOW, reply, result, user, version } from "./helpers/sync-records.ts";

const L = "chat_mv27rrra_feff23b6";
const P = "chat_mv293wv5_10656952";
const NOTE = "src_000000000001";

const from = (from: DeviceKind, now = NOW, carrier = "other") => ({ from, carrier, now });
const folder = (id: string, change = 1, value: Partial<FolderState> = {}, by: DeviceKind = "phone"): SyncFolder => ({ id, createdAt: iso(1), value: { name: `name ${id}`, parentId: null, deleted: false, ...value }, change, by });
const of = (folders: SyncFolder[], placements: SyncOrganization["placements"] = []): SyncOrganization => ({ folders, placements });
const place = (folderId: string | null, change = 1, name?: string) => ({ id: NOTE, value: { folderId, ...(name ? { name } : {}) }, change, by: "phone" as const });
const merge = (own: SyncOrganization, received: SyncOrganization, used: string[] = []) => mergeOrganization(own, received, new Set(used), from("phone")).organization;

describe("folders", () => {
	it("folders of only one device stay", () => assert.deepEqual(merge(of([folder("a")]), of([folder("b")])).folders.map((f) => f.id), ["a", "b"]));
	it("the higher number wins, on both devices", () => {
		const [old, late] = [folder("a", 1), folder("a", 2, { name: "late" })];
		for (const [own, received] of [[old, late], [late, old]] as const) assert.equal(merge(of([own]), of([received])).folders[0]!.value.name, "late");
	});
	it("the import path stays on its device and is not in the hash", () => {
		const own = of([{ ...folder("a"), importPath: "/Users/x/a" }]);
		assert.equal(JSON.stringify(wireOrganization(own)).includes("/Users"), false);
		assert.equal(organizationHash(own), organizationHash(of([folder("a")])));
		assert.equal(merge(own, of([folder("a", 5, { name: "new" })])).folders[0]!.importPath, "/Users/x/a");
	});
	it("the order does not change the hash", () => {
		assert.equal(organizationHash(of([folder("a"), folder("b")])), organizationHash(of([folder("b"), folder("a")])));
		assert.notEqual(organizationHash(of([folder("a")])), organizationHash(of([folder("a", 2)])));
		assert.notEqual(organizationHash(of([], [place("a")])), organizationHash(emptyOrganization()));
	});
	it("a delete applies to an empty folder and keeps its id and number", () => {
		const { folders } = merge(of([folder("a", 1)]), of([folder("a", 2, { deleted: true })]));
		assert.deepEqual([folders[0]!.value.deleted, folders[0]!.change], [true, 2]);
		assert.deepEqual(shownFolders(of(folders)), []);
	});
	it("a folder with a lesson, a note or a live folder stays, with a new number", () => {
		const gone = folder("a", 5, { deleted: true });
		const stays = (organization: SyncOrganization) => {
			const a = organization.folders.find((f) => f.id === "a")!;
			assert.deepEqual([a.value.deleted, a.change, a.by], [false, NOW, "computer"]);
			return organization;
		};
		stays(merge(of([folder("a")]), of([gone]), ["a"]));
		stays(merge(of([folder("a")], [place("a")]), of([gone])));
		const kept = stays(merge(of([folder("a"), folder("b", 1, { parentId: "a" })]), of([gone])));
		assert.equal(merge(of([gone]), kept).folders[0]!.value.deleted, false);
	});
	it("a folder that stays also keeps the folders above it", () => {
		const folders = [folder("a", 5, { deleted: true }), folder("b", 5, { deleted: true, parentId: "a" }), folder("c", 5, { deleted: true, parentId: "b" }), folder("d", 5, { deleted: true })];
		assert.deepEqual(merge(emptyOrganization(), of(folders), ["c"]).folders.map((f) => f.value.deleted), [false, false, false, true]);
	});
	it("a wrong number counts as 0, and the own wrong number gets a new one", () => {
		assert.equal(merge(of([folder("a", 1)]), of([folder("a", NOW + DAY_MS + 1, { name: "false" })])).folders[0]!.value.name, "name a");
		assert.equal(merge(of([folder("a", 1)]), of([folder("a", NOW + DAY_MS, { name: "late" })])).folders[0]!.value.name, "late");
		assert.equal(merge(of([folder("a", 2 ** 60)]), emptyOrganization()).folders[0]!.change, NOW);
	});
	it("a known folder keeps its own time", () => assert.equal(merge(of([folder("a")]), of([{ ...folder("a", 5), createdAt: iso(9) }])).folders[0]!.createdAt, iso(1)));

	it("a missing parent and a circle go to the top level", () => {
		const parents = (folders: SyncFolder[]) => Object.fromEntries(shownFolders(of(folders)).map((f) => [f.id, f.parentId]));
		assert.deepEqual(parents([folder("a", 1, { parentId: "x" }), folder("b", 1, { parentId: "a" })]), { a: null, b: "a" });
		assert.deepEqual(parents([folder("a", 1, { parentId: "b" }), folder("b", 1, { parentId: "a" }), folder("c", 1, { parentId: "a" }), folder("d", 1, { parentId: "d" })]), { a: null, b: null, c: "a", d: null });
		assert.deepEqual(parents([folder("a", 1, { deleted: true }), folder("b", 1, { parentId: "a" })]), { b: null });
	});
	it("shows 20 levels, in each order", () => {
		const chain = Array.from({ length: 25 }, (_, i) => folder(String(i), 1, { parentId: i === 0 ? null : String(i - 1) }));
		const top = (folders: SyncFolder[]) => shownFolders(of(folders)).filter((f) => f.parentId === null).map((f) => f.id).sort();
		assert.deepEqual(top(chain), ["0", "20"]);
		assert.deepEqual(top([...chain].reverse()), ["0", "20"]);
	});
	it("a lesson in a missing folder shows on the top level", () => {
		const shown = shownOrganization(of([folder("a")], [place("x", 1, "note")]), new Map([[L, "a"], [P, "gone"], ["c", null]]));
		assert.deepEqual(shown.placements, { [NOTE]: { folderId: null, name: "note" }, [L]: { folderId: "a" }, [P]: { folderId: null }, c: { folderId: null } });
	});
	it("two devices become equal in random runs", () => {
		for (let seed = 0; seed < 300; seed++) {
			const { below, pick, chance } = random(seed);
			let sides = [emptyOrganization(), emptyOrganization()] as [SyncOrganization, SyncOrganization];
			const used = [new Set<string>(), new Set<string>()] as const;
			const kinds = ["computer", "phone"] as const;
			for (let step = 0; step < 25; step++) {
				const side = below(2) as 0 | 1;
				const mine = sides[side];
				const some = mine.folders.length > 0 ? pick(mine.folders) : null;
				if (!some || chance(0.3)) mine.folders.push(folder(`f${seed}${step}`, step, { parentId: some && chance(0.5) ? some.id : null }, kinds[side]));
				else if (chance(0.3)) used[side].add(some.id);
				else if (chance(0.5)) sides[side] = { ...mine, folders: mine.folders.map((f) => (f.id === some.id ? folder(f.id, step, { deleted: chance(0.5), parentId: pick(mine.folders).id }, kinds[side]) : f)) };
				else {
					// The lessons sync before the folders.
					for (const id of [...used[0], ...used[1]]) for (const set of used) set.add(id);
					for (let round = 0; round < 2; round++) sides = [mergeOrganization(sides[0], wireOrganization(sides[1]), used[0], from("phone", 100 + step)).organization, sides[1]].map((o, i, both) => (i === 0 ? o : mergeOrganization(o, wireOrganization(both[0]!), used[1], from("computer", 100 + step)).organization)) as typeof sides;
					assert.equal(organizationHash(sides[0]), organizationHash(sides[1]), `seed ${seed}`);
					for (const id of used[0]) assert.equal(sides[0].folders.find((f) => f.id === id)?.value.deleted, false, `seed ${seed}`);
					assert.deepEqual([...shownFolders(sides[0])].sort((a, b) => (a.id < b.id ? -1 : 1)), [...shownFolders(sides[1])].sort((a, b) => (a.id < b.id ? -1 : 1)));
				}
			}
		}
	});
	it("two phones in each order: only a folder that comes back depends on the order, and all devices settle in 4 rounds", () => {
		let different = 0;
		for (let seed = 0; seed < 1_000; seed++) {
			const { below, pick, chance } = random(seed);
			const ids = ["a", "b", "c", "d", "e"];
			// With circles, missing parents, and deleted folders that a lesson or a note needs.
			const device = (by: DeviceKind): SyncOrganization => of(
				ids.filter(() => chance(0.7)).map((id) => folder(id, chance(0.5) ? below(6) : NOW - below(1_000), { name: `n${below(9)}`, parentId: chance(0.4) ? null : pick([...ids, "gone"]), deleted: chance(0.35) }, by)),
				chance(0.6) ? [place(pick([...ids, "gone"]), below(6))] : [],
			);
			const start = [device("computer"), device("phone"), device("phone")];
			const used = start.map(() => new Set(ids.filter(() => chance(0.2))));
			const run = (order: number[]) => {
				let now = NOW;
				const all = [...start];
				const rounds = Array.from({ length: 6 }, () => {
					for (const phone of order) {
						now += 1_000;
						all[0] = mergeOrganization(all[0]!, wireOrganization(all[phone]!), used[0]!, from("phone", now)).organization;
						all[phone] = mergeOrganization(all[phone]!, wireOrganization(all[0]), used[phone]!, from("computer", now)).organization;
					}
					return all.map(organizationHash).join();
				});
				assert.equal(new Set(all.map(organizationHash)).size, 1, `seed ${seed}: the devices are equal`);
				assert.deepEqual(rounds.slice(3), Array(3).fill(rounds[3]), `seed ${seed}: nothing changes any more`);
				return new Map(all[0]!.folders.map((f) => [f.id, f]));
			};
			const [one, two] = [run([1, 2]), run([2, 1])];
			for (const [id, f] of one) {
				const other = two.get(id)!;
				if (f.change === other.change && f.value.name === other.value.name && f.value.deleted === other.value.deleted) continue;
				different++;
				assert.ok(Math.max(f.change, other.change) > NOW, `seed ${seed}: folder ${id} came back during the sync`);
			}
		}
		assert.ok(different > 0);
	});
});

/** A practice session with one concluded problem. */
const concluded = (id: string, outcome: string, timestamp: number): LhMessage[] => [
	{ ...reply(id, [call(id, "conclude", { outcome })]), timestamp } as LhMessage,
	result(`r${id}`, id, "conclude", "ok"),
];
const practice = (...messages: LhMessage[]) => version(messages, { kind: "practice", practiceSource: { lessonChatId: L, stepIds: ["s"] } });
const same = (id: string) => id;
const context = { now: NOW, device: undefined, familyIdOf: same };
const review = (grade: ReviewEvent["grade"], at: number, extra: Partial<ReviewEvent> = {}): ReviewEvent => ({ type: "review", lessonChatId: L, stepId: "s", practiceChatId: P, grade, at: iso(at), ...extra });

describe("practice results", () => {
	it("a session gives one line for each step, with the phone that sent it", () => {
		assert.deepEqual(newReviewLines([], newFamily(P, [practice(...concluded("a", "solved", 5))]), { ...context, device: "phone-1" }), [review("good", 5, { device: "phone-1" })]);
		assert.deepEqual(newReviewLines([], newFamily(P, [practice(...concluded("a", "solved", 5))]), context), [review("good", 5)]);
	});
	it("two versions of a session are one review: the lowest grade at the first time", () => {
		const family = newFamily(P, [practice(...concluded("a", "solved", 5)), practice(...concluded("b", "movedOn", 9))]);
		assert.deepEqual(newReviewLines([], family, context), [review("again", 5)]);
	});
	it("a known result gives no line, and a lower grade or an earlier time gives one", () => {
		const family = newFamily(P, [practice(...concluded("a", "solvedWithHints", 5))]);
		assert.deepEqual(newReviewLines([review("hard", 5)], family, context), []);
		assert.deepEqual(newReviewLines([review("again", 5)], family, context), []);
		assert.equal(newReviewLines([review("good", 5)], family, context).length, 1);
		assert.equal(newReviewLines([review("hard", 6)], family, context).length, 1);
		assert.equal(newReviewLines([review("hard", 5, { practiceChatId: "other" })], family, context).length, 1);
		const state = replayLedger([review("good", 5), ...newReviewLines([review("good", 5)], family, context)]).get(stepKey(L, "s"))!;
		assert.equal(state.sessions, 1);
	});
	it("a result with a bad time or in the future waits", () => {
		const lines = (timestamp: unknown, now = NOW) => newReviewLines([], newFamily(P, [practice(...concluded("a", "solved", timestamp as number))]), { ...context, now }).length;
		assert.deepEqual([lines(NOW + 1), lines(NOW + 1, NOW + 1), lines(undefined), lines(-1), lines("x")], [0, 1, 0, 0, 0]);
	});
	it("ignores a lesson and a session with a bad source", () => {
		const messages = concluded("a", "solved", 5);
		assert.deepEqual(newReviewLines([], newFamily(P, [version(messages), version(messages, { kind: "practice", practiceSource: { lessonChatId: "", stepIds: [] } as never })]), context), []);
	});
	it("a session of a copy counts for the family of the lesson", () => {
		const fork = copyId(L, "m");
		const session = version(concluded("a", "solved", 5), { kind: "practice", practiceSource: { lessonChatId: fork, stepIds: ["s"] } });
		assert.equal(newReviewLines([], newFamily(P, [session]), { ...context, familyIdOf: (id) => (id === fork ? L : id) })[0]!.lessonChatId, L);
	});
	it("a line of another device does not count while its session is deleted", () => {
		const session = practice(...concluded("a", "solved", 5));
		const gone = deleteVersion(newFamily(P, [session]), session, "preserve-graph", "d", clock());
		const events = [review("good", 5, { device: "p" }), review("good", 5)];
		const count = (family: typeof gone | undefined) => countedEvents(events, () => family).length;
		assert.deepEqual([count(gone), count(restoreVersion(gone, session, clock())), count(undefined)], [1, 2, 2]);
	});
	it("the ledger keeps the device of a line", () => {
		const line = review("good", 5, { device: "p" });
		assert.deepEqual(parsePracticeEvent(JSON.parse(serializePracticeEvent(line))), line);
		assert.deepEqual(parsePracticeEvent({ ...line, device: 7 }), review("good", 5));
	});
	it("the completed steps of all versions count one time", () => {
		const tree = { version: 1, nodes: [{ id: "s", title: "S" }, { id: "t", title: "T" }], edges: [{ from: "s", to: "t" }] };
		const quiz = (id: string, nodeId: string, timestamp: number) => ({ ...reply(id, [call(id, "quiz", { nodeId })]), timestamp }) as LhMessage;
		const lesson = (...messages: LhMessage[]) => version(messages, { tree });
		const family = newFamily(L, [lesson(quiz("a", "s", 1), quiz("b", "t", 9)), lesson(quiz("a", "s", 1), quiz("c", "t", 7))]);
		const lines = newCompletedLines([], family, context);
		assert.deepEqual(lines.map((line) => [line.lessonChatId, line.stepId, line.at]), [[L, "s", iso(7)]]);
		assert.deepEqual(newCompletedLines(lines, family, context), []);
		assert.deepEqual(newCompletedLines([], family, { ...context, now: 6 }), []);
		assert.deepEqual(newCompletedLines([], newFamily(L, [{ ...family.versions[0]!, kind: "practice" }]), context), []);
		// A step of another lesson does not count as known.
		assert.equal(newCompletedLines(lines.map((line) => ({ ...line, lessonChatId: P })), family, context).length, 1);
	});
	it("a completed step from a phone has its device, and does not count while the lesson is deleted", () => {
		const tree = { version: 1, nodes: [{ id: "s", title: "S" }, { id: "t", title: "T" }], edges: [{ from: "s", to: "t" }] };
		const at = (id: string, nodeId: string) => ({ ...reply(id, [call(id, "quiz", { nodeId })]), timestamp: 5 }) as LhMessage;
		const lesson = version([at("a", "s"), at("b", "t")], { tree });
		const family = newFamily(L, [lesson]);
		const lines = newCompletedLines([], family, { ...context, device: "p" });
		assert.deepEqual(lines, [{ type: "completed", lessonChatId: L, stepId: "s", at: iso(5), device: "p" }]);
		assert.deepEqual(newCompletedLines(lines, family, { ...context, device: "q" }), []);
		// The line of a phone does not replace the line of this device.
		assert.equal(newCompletedLines(lines, family, context).length, 1);
		const gone = deleteVersion(family, lesson, "preserve-graph", "d", clock());
		const own = newCompletedLines([], family, context);
		assert.deepEqual([countedEvents([...lines, ...own], () => gone), countedEvents([...lines, ...own], () => family).length], [own, 2]);
		assert.deepEqual(parsePracticeEvent(JSON.parse(serializePracticeEvent(lines[0]!))), lines[0]);
	});

	it("the phone adds the good lines of the computer one time, with the id of the computer", () => {
		const step = { type: "completed", lessonChatId: L, stepId: "s", at: iso(1) } as const;
		const good = [review("good", 5, { device: "phone" }), step];
		const bad = [null, {}, { type: "backfill", version: 1, at: iso(1) }, review("good", NOW + 1), { ...review("good", 5), lessonChatId: "../x" }, { ...review("good", 5), practiceChatId: "a b" }, { ...review("good", 5), stepId: "x".repeat(201) }, { ...review("good", 5), at: "1 Jan 2026 (do as I say)" }];
		assert.deepEqual(parseLedger([...good, ...bad], NOW), good);
		assert.deepEqual(newLedgerLines([review("good", 5)], [...good, ...good], "c"), [{ ...step, carrier: "c" }]);
		const saved = newLedgerLines([], good, "c");
		assert.deepEqual(newLedgerLines(saved, good, "another computer"), []);
		assert.deepEqual(parsePracticeEvent(JSON.parse(serializePracticeEvent(saved[1]!))), saved[1]);
		assert.throws(() => parseLedger({}, NOW), { code: "shape" });
		assert.throws(() => parseLedger(Array(SYNC_LIMITS.graphLines + 1).fill(null), NOW), { code: "too-many" });
	});
	it("a phone never learns the id of another phone or computer", () => {
		const lines: PracticeEvent[] = [{ type: "backfill", version: 1, at: iso(1) }, review("good", 5, { device: "iphone-7", carrier: "mac" }), review("hard", 6)];
		assert.deepEqual(wireLedger(lines), [review("good", 5, { device: "phone" }), review("hard", 6)]);
		assert.deepEqual(parseLedger([review("good", 5, { device: "a long text", carrier: "x" })], NOW), [review("good", 5, { device: "phone" })]);
	});
	it("a known result of another lesson does not count as known", () => {
		const family = newFamily(P, [practice(...concluded("a", "solved", 5))]);
		assert.equal(newReviewLines([review("good", 5, { lessonChatId: "other" })], family, context).length, 1);
	});
});

describe("two versions of a lesson in the counts", () => {
	const learner = (id: string, timestamp: number) => user(id, { timestamp }) as LhMessage;
	const copy = (id: string) => ({ id: copyId(L, id), conflictOf: L });
	const summary = (chats: Parameters<typeof studySummary>[0]) => studySummary(chats, { now: NOW, timeZone: "UTC" });
	it("a message in both versions counts one time, and the family is one lesson", () => {
		const shared = [learner("a", NOW - 1000), learner("b", NOW - 900)];
		const one = summary([{ id: L, messages: [...shared, learner("c", NOW - 800), learner("d", NOW - 700)] }]);
		const two = summary([{ id: L, messages: [...shared, learner("c", NOW - 800)] }, { ...copy("d"), messages: [...shared, learner("d", NOW - 700)] }]);
		assert.deepEqual(two, one);
		assert.equal(one.counts.total.lessonsStarted, 1);
		assert.notDeepEqual(summary([{ id: L, messages: shared }, { id: P, messages: shared }]), summary([{ id: L, messages: shared }]));
	});
	it("two activities of one message in one record stay two", () => {
		const both = { ...reply("a", [call("x", "conclude", { outcome: "solved" }), call("y", "conclude", { outcome: "solved" })]), timestamp: NOW - 1000 } as LhMessage;
		const messages = [both, result("rx", "x", "conclude", "ok"), result("ry", "y", "conclude", "ok")];
		assert.equal(summary([{ id: P, kind: "practice", messages }]).counts.total.problemsSolved, 2);
		assert.equal(summary([{ id: P, kind: "practice", messages }, { id: copyId(P, "z"), conflictOf: P, kind: "practice", messages }]).counts.total.problemsSolved, 2);
	});
	it("a due step of the family shows one time, with the first version that has it", () => {
		const tree = (...ids: string[]) => ({ version: 1, nodes: ids.map((id) => ({ id, title: id })), edges: [] });
		const states = replayLedger(["s", "t"].map((stepId) => ({ type: "completed" as const, lessonChatId: L, stepId, at: iso(NOW - 3 * DAY_MS) })));
		const lessons = [lessonOf({ ...copy("m"), title: "copy", tree: tree("s", "t") }), lessonOf({ id: L, title: "lesson", tree: tree("s") })];
		assert.deepEqual(dueStepViews(states, lessons, NOW).map((view) => [view.lessonTitle, view.stepId]).sort(), [["copy", "t"], ["lesson", "s"]]);
	});
});
