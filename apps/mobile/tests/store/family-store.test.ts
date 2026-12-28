/** The lesson families, the marks and the Trash on the phone (ADR 0005, slice S3). */
import { sync } from "lh-solo-engine";

import type { SideChatThread } from "@/lib/shared";
import { sha256OfBase64 } from "@/store/image-files";

import { makeTestStore } from "../helpers/local-store";
import {
	body,
	DAY,
	deleteOf,
	dump,
	failed,
	FAMILY,
	familyOf,
	idsOf,
	MAC,
	MAC_2,
	NOW,
	OTHER,
	thread,
	turn,
	user,
	users,
	version,
	type TestStore,
} from "../helpers/sync-records";
import { PNG } from "../helpers/store-v1";

const PICTURE = sha256OfBase64(PNG);

describe("lesson families", () => {
	let store: TestStore;
	beforeEach(() => {
		store = makeTestStore();
	});
	afterEach(() => store.close());
	const receive = (raw: unknown, arrival = MAC, id = FAMILY) =>
		store.sync.families.receive(id, raw, arrival);
	const shown = () => store.chats.listChats().map((c) => c.id);
	/** A lesson of the learner with these messages. */
	function lesson(...ids: string[]) {
		const { id } = store.chats.createChat("Mine");
		store.chats.saveMessages(id, users(...ids));
		return id;
	}

	it("saves and loads each field of a family", () => {
		const image = { mimeType: "image/png" as const, width: 2, height: 3, data: "" };
		const side = thread("s1", "a", ["q1", "q2"]);
		const mark = { carrier: "mac-1", relayed: true as const };
		const family: ReturnType<typeof familyOf> = {
			id: FAMILY,
			versions: [
				version(users("a", "b"), {
					...mark,
					name: { value: "Name", change: 7, by: "computer" },
					folder: { value: "folder_1", change: 8, by: "phone" },
					practiceSource: { lessonChatId: OTHER, stepIds: ["x"] },
					kind: "practice",
					turns: [{ ...turn("t1", "a"), ...mark }, turn("t2", "b")] as never,
					extractions: [
						{ startedAt: 1, at: "x", durationMs: 1, stages: {}, carrier: "mac-2" },
					] as never,
					sideChats: [
						{
							...side,
							carrier: "mac-2",
							messages: [{ ...side.messages[0]!, ...mark }, side.messages[1]!],
						},
					],
					imageSnapshots: { [PICTURE]: { ...image, ...mark } },
				}),
				version(users("a", "c")),
			],
			trash: [
				{ version: version(users("a", "d"), mark), daysLeft: null },
				{ version: version(users("a", "e")), daysLeft: 12 },
			],
			deletes: [
				deleteOf(FAMILY, ["a", "d"], {
					...mark,
					heldIds: ["a", "d"],
					applied: true,
					keepsRest: true,
					cancelled: true,
				}),
				deleteOf(FAMILY, ["a", "e"], { heldIds: [], mode: "delete-nodes" }),
			] as never,
			otherTexts: [{ carrier: "mac-2", message: user("a", { content: "other" }) }],
		};
		receive(body([version(users("a"))]));
		store.sync.families.change(FAMILY, () => family);
		expect(JSON.parse(JSON.stringify(familyOf(store)))).toEqual(JSON.parse(JSON.stringify(family)));
		expect(store.chats.originOf(FAMILY)).toBe("synced");
	});

	it("shows a lesson from a computer, and the learner continues it", () => {
		const result = receive(body([version(users("a", "b"))]));
		expect(result).toMatchObject({ ok: true, tooLarge: false });
		expect(store.chats.originOf(FAMILY)).toBe("synced");
		expect(store.chats.isPhoneLesson(FAMILY)).toBe(true);
		expect(familyOf(store).versions[0]).toMatchObject({ carrier: "mac-1" });
		expect(store.outbox.has("chat", FAMILY)).toBe(false);

		const before = familyOf(store);
		const messages = [...store.chats.getChat(FAMILY)!.messages, user("c")];
		store.chats.saveMessages(FAMILY, messages);
		expect(store.chats.originOf(FAMILY)).toBe("local");
		expect(store.outbox.has("chat", FAMILY)).toBe(true);
		// The port gives the same family as the rule.
		const updatedAt = store.chats.getChat(FAMILY)!.updatedAt;
		const byRule = sync.continueVersion(
			before,
			before.versions[0]!,
			{ messages, updatedAt },
			{ now: NOW, device: "phone" },
		);
		expect(familyOf(store)).toEqual(byRule);
	});

	it("keeps the mark after a write that is not a change of the lesson", () => {
		receive(body([version(users("a", "b"), { turns: [turn("t1", "a")] as never })]));
		const messages = store.chats.getChat(FAMILY)!.messages;
		store.chats.saveMessages(FAMILY, [...messages, failed("x")]);
		store.chats.saveSettings(FAMILY, { model: { provider: "p", id: "m" } });
		store.chats.appendTurnUsage(FAMILY, turn("t2", "b") as never);
		const [mine] = familyOf(store).versions;
		expect(mine!.carrier).toBe("mac-1");
		// The new line is of the learner, and the other one keeps its mark.
		expect(mine!.turns.map((t) => [t.id, t.carrier])).toEqual([
			["t1", "mac-1"],
			["t2", undefined],
		]);
	});

	it("a new side chat message of the learner has no mark, and the others keep theirs", () => {
		receive(body([version(users("a"), { sideChats: [thread("s1", "a", ["q1"])] })]));
		store.chats.updateSideChats(
			FAMILY,
			(threads) =>
				threads.map((t) => ({
					...t,
					messages: [...t.messages, { id: "mine", role: "user", text: "why", at: "x" }],
				})) as SideChatThread[],
		);
		const [mine] = familyOf(store).versions;
		expect(mine!.carrier).toBe("mac-1");
		expect(mine!.sideChats[0]!.carrier).toBe("mac-1");
		expect(mine!.sideChats[0]!.messages.map((m) => m.carrier)).toEqual(["mac-1", undefined]);
	});

	it("a new name by the learner has a higher change number and wins", () => {
		receive(
			body([version(users("a"), { name: { value: "Mac", change: NOW + 5000, by: "computer" } })]),
		);
		store.chats.renameChat(FAMILY, "Phone");
		const [mine] = familyOf(store).versions;
		expect(mine!.name).toEqual({ value: "Phone", change: NOW + 5001, by: "phone" });
		expect(mine!.carrier).toBeUndefined();
		receive(
			body([version(users("a"), { name: { value: "Mac", change: NOW + 5000, by: "computer" } })]),
		);
		expect(store.chats.getChat(FAMILY)!.title).toBe("Phone");
	});

	it("shows both versions of a conflict, and each one keeps its settings, fields and jobs", () => {
		const id = lesson("a", "p");
		store.chats.saveSettings(id, { model: { provider: "p", id: "m" } });
		store.db.run("UPDATE chats SET extra_json = ? WHERE id = ?", '{"futureField":1}', id);
		const job = store.jobs.createJob({ kind: "research", chatId: id, toolCallId: "c" });
		// The message from the computer comes first at the fork. Thus the version of the phone gets a new record id.
		receive(body([version(users("a", "m").map((m) => ({ ...m, timestamp: 1 })))]), MAC, id);
		const copy = shown().find((other) => other !== id)!;
		expect(sync.isCopyId(copy)).toBe(true);
		const records = [id, copy].map((one) => store.chats.getChat(one)!);
		const mine = records.find((record) => idsOf(record.messages) === "a p")!;
		const theirs = records.find((record) => idsOf(record.messages) === "a m")!;
		expect(mine).toMatchObject({ settings: { model: { id: "m" } }, futureField: 1 });
		expect(theirs.settings).toBeUndefined();
		expect(store.chats.getChat(copy)!.conflictOf).toBe(id);
		expect(store.chats.getChat(id)!.conflictOf).toBeUndefined();
		expect(store.jobs.getJob(job.id)!.chatId).toBe(mine.id);
		expect(store.jobs.listJobs(mine.id)).toHaveLength(1);
		expect(store.jobs.listJobs(theirs.id)).toEqual([]);
		// The same request again changes nothing.
		const before = dump(store);
		receive(body([version(users("a", "m").map((m) => ({ ...m, timestamp: 1 })))]), MAC, id);
		expect(dump(store)).toEqual(before);
	});

	it("moves a deleted lesson to the Trash with its jobs, and a restore brings all back", () => {
		const id = lesson("a", "b");
		store.chats.saveSettings(id, { model: { provider: "p", id: "m" } });
		const job = store.jobs.createJob({ kind: "demo", chatId: id, toolCallId: "c" });
		const before = store.chats.getChat(id);
		expect(store.chats.deleteChat(id)).toBe(true);
		expect(shown()).toEqual([]);
		expect(store.chats.getChat(id)).toBeNull();
		expect(store.sync.families.trash()).toEqual([
			{ family: id, key: expect.any(String), title: "Mine", daysLeft: 30 },
		]);
		expect(familyOf(store, id).deletes).toMatchObject([
			{ messageIds: ["a", "b"], mode: "preserve-graph", heldIds: ["a", "b"] },
		]);
		expect(store.outbox.pending().find((e) => e.entity === "chat")).toMatchObject({ op: "delete" });
		expect(store.jobs.listJobs(id)).toEqual([]);

		store.sync.families.restore(store.sync.families.trash());
		expect(store.chats.getChat(id)).toEqual(before);
		expect(store.jobs.getJob(job.id)!.chatId).toBe(id);
		expect(store.sync.families.trash()).toEqual([]);
		expect(store.outbox.pending().find((e) => e.entity === "chat")).toMatchObject({ op: "put" });
	});

	it("a delete from a computer needs a notice, and only the shown versions start their days", () => {
		const ids = [lesson("a"), lesson("b")];
		for (const [i, id] of ids.entries())
			receive(body([], [deleteOf(id, [i === 0 ? "a" : "b"])]), MAC, id);
		expect(store.sync.families.trash().map((t) => t.daysLeft)).toEqual([null, null]);
		store.sync.families.startTrashDays(
			store.sync.families.trash().filter((t) => t.family === ids[0]),
		);
		expect(
			Object.fromEntries(store.sync.families.trash().map((t) => [t.family, t.daysLeft])),
		).toEqual({ [ids[0]!]: 30, [ids[1]!]: null });
		// Only the version of the list comes back.
		store.sync.families.restore([{ family: ids[1]!, key: "wrong" }]);
		expect(shown()).toEqual([]);
	});

	it("an old form of an id works for a known lesson, also in the Trash, and for no other", () => {
		const old = "my-old-lesson";
		store.chats.importChat(
			{ id: old, title: "Old", createdAt: "x", updatedAt: "x", messages: users("a") },
			"local",
		);
		store.chats.deleteChat(old);
		expect(receive(body([version(users("a", "b"))]), MAC, old)).toMatchObject({ ok: true });
		expect(idsOf(store.chats.getChat(old)!.messages)).toBe("a b");
		expect(receive(body([version(users("a"))]), MAC, "another-old-lesson")).toEqual({
			ok: false,
			refusal: "id",
		});
	});

	it("a family with only delete records shows no lesson", () => {
		receive(body([], [deleteOf(FAMILY, ["z"])]));
		expect(shown()).toEqual([]);
		expect(store.sync.families.ids()).toEqual([FAMILY]);
		expect(familyOf(store).deletes).toHaveLength(1);
	});

	it("a wrong body, a wrong id and a list over its limit change nothing", () => {
		const id = lesson("a");
		const before = dump(store);
		const many = Array.from({ length: 41 }, (_, i) => version(users(`v${i}`)));
		for (const raw of [
			null,
			[],
			"x",
			{ versions: [] },
			{ versions: "x", deletes: [] },
			body([version([{ id: "../x", role: "user", content: "x" } as never])]),
			body([version([{ id: "x", role: "system", content: "x" } as never])]),
			body(many),
			body([], [deleteOf(OTHER, ["a"])]),
		])
			expect(receive(raw, MAC, id)).toMatchObject({ ok: false });
		for (const wrong of ["", "../../x", "fork_0123", "CHAT_ABCDEF12_00000001", "__proto__"])
			expect(receive(body([version(users("a"))]), MAC, wrong)).toEqual({
				ok: false,
				refusal: "id",
			});
		expect(dump(store)).toEqual(before);
	});

	it("a false text for a known message does not replace the text of the learner", () => {
		const id = lesson("a", "b");
		receive(body([version([user("a", { content: "false" }), user("b")])]), MAC, id);
		expect(store.chats.getChat(id)!.messages[0]).toMatchObject({ content: "text a" });
		expect(familyOf(store, id).otherTexts).toMatchObject([
			{ carrier: "mac-1", message: { id: "a", content: "false" } },
		]);
	});

	it("a hostile computer deletes all lessons: they are in the Trash, and their pictures stay", () => {
		const id = lesson("a");
		store.chats.saveImageSnapshot(id, PICTURE, {
			mimeType: "image/png",
			data: PNG,
			width: 2,
			height: 3,
		});
		receive(body([], [deleteOf(id, ["a"], { mode: "delete-nodes" })]), MAC, id);
		expect(shown()).toEqual([]);
		expect(store.files.names()).toEqual([`${PICTURE}.png`]);
		store.sync.families.restore(store.sync.families.trash());
		expect(store.chats.getChat(id)!.imageSnapshots![PICTURE]!.data).toBe(PNG);
	});

	it("removes a picture only when no lesson and no version in the Trash uses it", () => {
		const ids = [lesson("a"), lesson("b")];
		for (const id of ids)
			store.chats.saveImageSnapshot(id, PICTURE, {
				mimeType: "image/png",
				data: PNG,
				width: 2,
				height: 3,
			});
		store.chats.deleteChat(ids[0]!);
		store.sync.emptyTrash();
		expect(store.files.names()).toEqual([`${PICTURE}.png`]);
		store.chats.deleteChat(ids[1]!);
		expect(store.files.names()).toEqual([`${PICTURE}.png`]);
		store.sync.emptyTrash();
		expect(store.files.names()).toEqual([]);
	});

	it("keeps the picture when the delete does not reach the disk", () => {
		const id = lesson("a");
		store.chats.saveImageSnapshot(id, PICTURE, {
			mimeType: "image/png",
			data: PNG,
			width: 2,
			height: 3,
		});
		store.chats.deleteChat(id);
		expect(() =>
			store.db.transaction(() => {
				store.sync.emptyTrash();
				throw new Error("disk");
			}),
		).toThrow("disk");
		expect(store.files.names()).toEqual([`${PICTURE}.png`]);
		expect(store.sync.families.trash()).toHaveLength(1);
	});

	it("shows a picture of a synced message when its bytes are here, and saves only its id", () => {
		const block = { type: "image", mimeType: "image/png", sha256: PICTURE };
		const message = user("a", { content: [{ type: "text", text: "x" }, block] });
		receive(body([version([message])]));
		const content = () =>
			(store.chats.getChat(FAMILY)!.messages[0] as { content: unknown[] }).content[1];
		expect(content()).toEqual(block);
		expect(store.sync.pictures.save(PICTURE, "image/png", "AAAA")).toBe(false);
		expect(store.sync.pictures.save("../x", "image/png", PNG)).toBe(false);
		expect(store.sync.pictures.save(PICTURE, "text/html", PNG)).toBe(false);
		expect(store.files.names()).toEqual([]);
		expect(store.sync.pictures.save(PICTURE, "image/png", PNG)).toBe(true);
		expect(store.sync.pictures.read(PICTURE)).toBe(PNG);
		expect(content()).toEqual({ type: "image", mimeType: "image/png", data: PNG });
		store.chats.saveMessages(FAMILY, [...store.chats.getChat(FAMILY)!.messages, user("b")]);
		const rows = store.db.all<{ json: string }>("SELECT json FROM messages ORDER BY seq");
		expect(rows[0]!.json).toContain(PICTURE);
		expect(rows[0]!.json).not.toContain(PNG);
		store.chats.deleteChat(FAMILY);
		expect(store.files.names()).toHaveLength(1);
		store.sync.emptyTrash();
		expect(store.files.names()).toEqual([]);
	});

	it("a full family takes no new version from another device, but the learner can continue", () => {
		store.close();
		store = makeTestStore(undefined, { familyBytes: 3000 });
		const id = lesson("a");
		const large = user("big", { content: "x".repeat(4000) });
		const raw = body([version([...users("a"), large])], [deleteOf(id, ["q"])]);
		expect(receive(raw, MAC, id)).toMatchObject({ ok: true, tooLarge: true });
		expect(idsOf(store.chats.getChat(id)!.messages)).toBe("a");
		expect(familyOf(store, id).deletes).toHaveLength(1);
		// The limit is not for the learner, and a known version passes also over the limit.
		const mine = [...users("a"), { ...large, id: "mine" }];
		store.chats.saveMessages(id, mine);
		expect(idsOf(store.chats.getChat(id)!.messages)).toBe("a mine");
		expect(receive(body([version(mine)]), MAC, id)).toMatchObject({ ok: true, tooLarge: false });
	});

	it("a family that this app cannot read stays as it is", () => {
		const [newer, broken] = [lesson("a"), lesson("b")];
		store.db.run("UPDATE chats SET version = 99 WHERE id = ?", newer!);
		store.db.run("UPDATE messages SET json = 'x' WHERE chat_id = ?", broken!);
		const before = dump(store);
		expect(receive(body([], [deleteOf(newer!, ["a"])]), MAC, newer)).toEqual({
			ok: false,
			refusal: "newer",
		});
		expect(receive(body([], [deleteOf(broken!, ["b"])]), MAC, broken)).toEqual({
			ok: false,
			refusal: "unreadable",
		});
		expect(dump(store)).toEqual(before);
	});

	it("a stop at each write of a save changes nothing", () => {
		const id = lesson("a", "p");
		const before = dump(store);
		const run = store.db.run.bind(store.db);
		let stops = 0;
		for (let stopAt = 1; stopAt < 200; stopAt++) {
			let step = 0;
			const spy = jest.spyOn(store.db, "run").mockImplementation((source, ...params) => {
				if (++step === stopAt) throw new Error("the app stopped");
				return run(source, ...params);
			});
			let isSaved = false;
			try {
				receive(body([version(users("a", "m"))]), MAC, id);
				isSaved = true;
			} catch {
				stops++;
			}
			spy.mockRestore();
			if (isSaved) break;
			expect(dump(store)).toEqual(before);
		}
		expect(stops).toBeGreaterThan(5);
		expect(shown()).toHaveLength(2);
	});

	it("the mirror of a second computer changes no synced lesson", () => {
		receive(body([version(users("a", "b"))]));
		const before = dump(store);
		const copy = { id: FAMILY, title: "False", createdAt: "x", updatedAt: "x" };
		expect(store.chats.importChat({ ...copy, messages: [] }, "mirror")).toBe(false);
		store.chats.importSummary(
			{ ...copy, kind: "teach", messageCount: 0, phase: "teach" } as never,
			"mirror",
		);
		store.chats.forgetChat(FAMILY);
		expect(dump(store)).toEqual(before);
	});

	it("a synced lesson takes the place of a mirror copy, and takes nothing from it", () => {
		store.chats.importChat(
			{
				id: FAMILY,
				title: "Copy",
				createdAt: "x",
				updatedAt: "x",
				messages: users("a", "old"),
				settings: { model: { provider: "p", id: "m" } },
			},
			"mirror",
		);
		expect(store.sync.families.read(FAMILY)).toEqual({ state: "missing" });
		receive(body([version(users("a", "b"))]));
		const record = store.chats.getChat(FAMILY)!;
		expect(record.title).toBe("From the Mac");
		expect(idsOf(record.messages)).toBe("a b");
		expect(record.settings).toBeUndefined();
		expect(store.sync.families.trash()).toEqual([]);
	});

	it("a second computer relays the mark, and the first carrier stays", () => {
		receive(body([version(users("a"))]));
		receive(body([version(users("a"))]), MAC_2);
		expect(familyOf(store).versions).toMatchObject([{ carrier: "mac-1" }]);
	});

	it("removes the delete records of a removed computer that moved nothing here", () => {
		const id = lesson("a");
		receive(
			body(
				[],
				[deleteOf(id, ["a"]), deleteOf(id, ["z"]), deleteOf(id, ["y"], { cancelled: true })],
			),
			MAC,
			id,
		);
		receive(body([], [deleteOf(id, ["x"])]), MAC_2, id);
		store.sync.removeComputer("mac-1");
		expect(familyOf(store, id).deletes.map((d) => d.messageIds.join())).toEqual(["a", "y", "x"]);
		expect(store.sync.families.trash()).toHaveLength(1);
	});

	it("counts one day of use for each date, also with a wrong clock, and never before the notice", () => {
		const [mine, theirs] = [lesson("a"), lesson("b")];
		store.chats.deleteChat(mine!);
		receive(body([], [deleteOf(theirs!, ["b"])]), MAC, theirs);
		const days = () =>
			Object.fromEntries(store.sync.families.trash().map((t) => [t.family, t.daysLeft]));
		expect(store.sync.passTrashDay("2026-11-23")).toBe(true);
		expect(store.sync.passTrashDay("2026-11-23")).toBe(false);
		expect(days()).toEqual({ [mine!]: 29, [theirs!]: null });
		// The clock jumps 10 years and comes back.
		expect(store.sync.passTrashDay("2036-11-23")).toBe(true);
		expect(store.sync.passTrashDay("2026-11-24")).toBe(false);
		expect(days()).toEqual({ [mine!]: 28, [theirs!]: null });
		for (let i = 1; i <= 28; i++)
			store.sync.passTrashDay(
				new Date(Date.parse("2036-11-23T12:00:00Z") + i * DAY).toISOString().slice(0, 10),
			);
		expect(days()).toEqual({ [theirs!]: null });
		// The record stays, so the lesson does not come back.
		receive(body([version(users("a"))]), MAC, mine);
		expect(store.chats.getChat(mine!)).toBeNull();
	});

	it("removes the jobs with the version that leaves the Trash", () => {
		const id = lesson("a");
		store.jobs.createJob({ kind: "demo", chatId: id, toolCallId: "c" });
		store.chats.deleteChat(id);
		expect(store.db.all("SELECT * FROM jobs")).toHaveLength(1);
		store.sync.emptyTrash();
		expect(store.db.all("SELECT * FROM jobs")).toEqual([]);
	});
});
