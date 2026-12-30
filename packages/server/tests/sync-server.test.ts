/**
 * The server with a lesson that has two versions, and with lessons in the Trash
 * (ADR 0005, S2): the practice, the ledger, the coverage, the extraction, the
 * deletes and what leaves the server.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ChatRecord, CoverageEntry, GraphNode, NotesSource, SessionCheckpoint, SideChatThread } from "@orbitutor/core/contracts";
import { newFamily, type SyncVersion } from "@orbitutor/core/sync/index";
import { DAY_MS, extraction, iso, NOW, thread, turn, user, version } from "./helpers/sync-records.ts";
import { withDiskError } from "./helpers/sync-disk.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-server-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const { PATHS } = await import("#server/config.ts");
const { stores } = await import("../src/server/stores.ts");
const { deleteChatSession, sessionCoverage } = await import("../src/server/chats.ts");
const { deleteGraphNode, graphRevision } = await import("../src/server/graph.ts");
const { deleteSources } = await import("../src/server/source-deletion.ts");
const { duePracticeSteps, lessonPracticeSteps } = await import("../src/server/practice.ts");
const { startStepPractice } = await import("../src/server/practice-start.ts");
const { studySummaryFor } = await import("../src/server/study.ts");
const { persistTurn } = await import("../src/server/turn-service.ts");
const { shownGraphStore } = await import("../src/server/shown-graph.ts");
const { commitPositions } = await import("../src/server/commit-positions.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { createExtractionPipeline } = await import("../src/agent/subagents/extraction.ts");
const { coverageSlots } = await import("@orbitutor/core/coverage");
const { moveChatsToTrash, startTrash } = await import("../src/server/trash.ts");
const { createFauxCore, fauxAssistantMessage, fauxToolCall } = await import("@earendil-works/pi-ai");
const { GET: getChatRoute, DELETE: deleteChatRoute } = await import("#server/routes/chats/[id].ts");
const { GET: getSideChats } = await import("#server/routes/chats/[id]/side-chats.ts");
const { POST: invert } = await import("#server/routes/chats/[id]/artifact-ui.ts");
const { createPluginLearningData } = await import("../src/server/plugin-learning.ts");
const { buildSubagentSteer } = await import("@orbitutor/core/contracts");

beforeEach(() => { for (const name of fs.readdirSync(root)) fs.rmSync(path.join(root, name), { recursive: true, force: true }); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

const { chatStore, graphStore, practiceReviewStore, syncStore } = stores;
const L = "chat_mv27rrra_feff23b6";
const T0 = NOW - 40 * DAY_MS;
const quiz = (id: string, nodeId: string, timestamp: number) => ({ id, role: "assistant", timestamp, content: [{ type: "text", text: `About ${nodeId}` }, { type: "toolCall", id: `c-${id}`, name: "quiz", arguments: { nodeId } }] }) as unknown as SyncVersion["messages"][number];
const tree = { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c", title: "C" }], edges: [], version: 1 } as unknown as NonNullable<ChatRecord["tree"]>;
const node = (id: string, evidence: [string, string][]): GraphNode => ({ id, name: id, statement: `${id} statement`, aliases: [], createdAt: iso(NOW), provenance: evidence.map(([chatId, messageId]) => ({ chatId, messageId })) });
/** The lesson has two versions. Each one went another way after its first message. */
function twoVersions(): { copy: string } {
	syncStore.updateFamily(L, () => newFamily(L, [
		version([quiz("m1", "a", T0), quiz("m2", "b", T0 + 1000)], { tree }),
		version([quiz("m1", "a", T0), quiz("x1", "b", T0 + 2000), quiz("x2", "c", T0 + 3000)], { tree, name: { value: "Copy", change: 1, by: "phone" } }),
	]));
	return { copy: syncStore.lessonFinder()(L).find((id) => id !== L)! };
}
const params = <T extends object>(value: T) => ({ params: Promise.resolve(value) });

describe("one lesson with two versions", () => {
	it("the practice ledger has one line for each step, with the family id", () => {
		const { copy } = twoVersions();
		const steps = lessonPracticeSteps(practiceReviewStore, chatStore, copy, NOW, syncStore)!;
		const events = practiceReviewStore.readEvents().filter((e) => e.type === "completed");
		assert.deepEqual(events.map((e) => [e.lessonChatId, e.stepId]).sort(), [[L, "a"], [L, "b"]]);
		const stateOf = (list: typeof steps.steps) => list.map((step) => JSON.stringify(step));
		assert.deepEqual(stateOf(lessonPracticeSteps(practiceReviewStore, chatStore, L, NOW, syncStore)!.steps).slice(0, 1), stateOf(steps.steps).slice(0, 1), "both versions show the same state of a step");
	});
	it("a new turn in the copy writes the family id", () => {
		const { copy } = twoVersions();
		persistTurn(chatStore, copy, 0, [quiz("x3", "a", T0 + 5000) as unknown as AgentMessage], false, practiceReviewStore);
		assert.ok(practiceReviewStore.readEvents().length > 0);
		assert.ok(practiceReviewStore.readEvents().every((e) => e.type === "backfill" || e.lessonChatId === L));
	});
	it("the due list finds the steps when only the copy has them", () => {
		twoVersions();
		const due = duePracticeSteps(practiceReviewStore, chatStore, NOW, syncStore);
		assert.deepEqual([...new Set(due.steps.map((step) => step.stepId))].sort(), ["a", "b"]);
		assert.equal(due.steps.length, new Set(due.steps.map((step) => `${step.lessonChatId} ${step.stepId}`)).size, "a step shows one time");
	});
	for (const first of [0, 1]) {
		it(`the due list finds the steps when only version ${first + 1} has a plan`, () => {
			const lists = [[quiz("m1", "a", T0), quiz("m2", "b", T0 + 1000)], [quiz("m1", "a", T0), quiz("x1", "b", T0 + 2000)]];
			syncStore.updateFamily(L, () => newFamily(L, lists.map((messages, at) => version(messages, at === first ? { tree } : {}))));
			assert.equal(syncStore.lessonFinder()(L).length, 2);
			assert.deepEqual(duePracticeSteps(practiceReviewStore, chatStore, NOW, syncStore).steps.map((step) => step.stepId), ["a"]);
		});
	}
	it("a practice from the copy saves the family id, and gets the ideas of the lesson", () => {
		const { copy } = twoVersions();
		graphStore.appendNode(node("n_1", [[L, "x1"]]));
		const result = startStepPractice({ chatStore, graphStore: shownGraphStore, strong: { model: { provider: "openrouter", id: "m-1" }, thinkingLevel: "low" } }, { lessonChatId: copy, stepIds: ["b"] });
		const record = chatStore.getChat((result.body as { id: string }).id)!;
		assert.equal(record.practiceSource?.lessonChatId, L);
		assert.match(JSON.stringify(record.messages), /n_1/);
	});
	it("the study summary counts the steps of the lesson one time", () => {
		twoVersions();
		const summary = studySummaryFor("UTC", NOW);
		assert.equal(practiceReviewStore.readEvents().filter((e) => e.type === "completed").length, 2);
		assert.ok(summary);
	});
	it("the coverage of the copy uses the family id", () => {
		const { copy } = twoVersions();
		const shared = coverageSlots(chatStore.getChat(copy)!.messages)[0]!;
		graphStore.appendCoverage({ chatId: L, fp: shared.fp, tokens: 1, foldedAt: iso(NOW) });
		assert.deepEqual([sessionCoverage(copy)!.coveredCount, sessionCoverage(copy)!.lastFoldedAt, sessionCoverage(L)!.coveredCount], [1, iso(NOW), 1]);
	});
	it("the extraction of the copy writes ideas and coverage with the family id, and the usage with the lesson", async () => {
		const { copy } = twoVersions();
		const engine = (name: string, args: object) => {
			const faux = createFauxCore({});
			faux.setResponses(Array.from({ length: 6 }, () => fauxAssistantMessage([fauxToolCall(name, args as never)])));
			return { model: faux.getModel(), streamFn: faux.streamSimple };
		};
		const pipeline = createExtractionPipeline({
			chatStore, graphStore, shownGraphStore,
			extractor: engine("submit_findings", { propositions: [{ id: "p1", name: "Idea", statement: "An idea.", messageId: "x1" }], chains: [] }),
			auditor: engine("submit_review", { links: [] }),
		});
		await pipeline.runExtraction(copy);
		assert.deepEqual(graphStore.readNodes().map((line) => line.provenance), [[{ chatId: L, messageId: "x1" }]]);
		assert.ok(graphStore.readCoverage().length > 0 && graphStore.readCoverage().every((row) => row.chatId === L));
		assert.deepEqual([chatStore.getChat(copy)!.extractions?.length, chatStore.getChat(L)!.extractions], [1, undefined]);
	});
});

describe("the probe handoff", () => {
	it("has the same id in each version of a lesson, and goes to its own record", async () => {
		const { buildProbeHandoffSteer } = await import("@orbitutor/core/contracts");
		const { copy } = twoVersions();
		const steer = buildProbeHandoffSteer(copy, chatStore.getChat(copy)!.conflictOf);
		assert.deepEqual([steer.id, steer.details], [`steer_probe_${L}`, { chatId: copy }]);
		assert.equal(buildProbeHandoffSteer(L, chatStore.getChat(L)!.conflictOf).id, steer.id);
	});
});

describe("the ledger lines of another device", () => {
	it("do not count while their lesson is deleted here, and count again after a restore", async () => {
		twoVersions();
		const at = iso(T0);
		practiceReviewStore.appendEvents([{ type: "backfill", version: 1, at }, { type: "completed", lessonChatId: L, stepId: "a", at, device: "phone-1" } as never]);
		const { countedHere } = await import("../src/server/practice.ts");
		const count = () => countedHere(practiceReviewStore.readEvents(), syncStore).length;
		assert.equal(count(), 2);
		for (const id of syncStore.lessonFinder()(L)) await deleteChatSession(id, "preserve-graph");
		for (const id of syncStore.lessonFinder()(L)) await deleteChatSession(id, "preserve-graph");
		assert.deepEqual([syncStore.lessonFinder()(L), count()], [[], 1]);
		syncStore.restoreFromTrash(new Map([[L, new Set(syncStore.listTrash().map((entry) => entry.key))]]));
		assert.equal(count(), 2);
	});
});

describe("the deletes", () => {
	const lesson = (title: string, ids = "m") => {
		const { id } = chatStore.createChat(title);
		chatStore.saveMessages(id, ids.split(" ").map((m) => user(m)));
		return id;
	};
	it("a lesson goes to the Trash with its pictures, and the revision of the graph changes", async () => {
		syncStore.updateFamily(L, () => newFamily(L, [version([user("m")], { imageSnapshots: { ["a".repeat(64)]: { mimeType: "image/png", data: "AA==" } as never } })]));
		graphStore.appendNode(node("n", [[L, "m"]]));
		const before = graphRevision();
		await new Promise((resolve) => setTimeout(resolve, 5));
		const outcome = await deleteChatSession(L, "delete-nodes");
		assert.ok(outcome.ok && outcome.stats.nodesRemoved === 1 && outcome.graphRevision > before);
		const read = syncStore.readFamily(L);
		assert.ok(read.state === "ok" && Object.keys(read.family.trash[0]!.version.imageSnapshots ?? {}).length === 1);
	});
	it("a running turn in the other version refuses the delete", async () => {
		const { copy } = twoVersions();
		beginTurn(copy);
		try {
			const outcome = await deleteChatSession(L, "preserve-graph");
			assert.ok(!outcome.ok && outcome.code === "turn_in_flight");
			assert.equal(syncStore.listTrash().length, 0);
		} finally {
			endTurn(copy);
		}
	});
	const refused: [string, (id: string) => void, number, string, RegExp][] = [
		["a damaged family file", (id) => { fs.mkdirSync(path.join(root, "sync", "families"), { recursive: true }); fs.writeFileSync(path.join(root, "sync", "families", `${id}.jsonl`), "{"); }, 409, "lesson_unreadable", /cannot read the files of this lesson/],
		["a newer family file", (id) => { fs.mkdirSync(path.join(root, "sync", "families"), { recursive: true }); fs.writeFileSync(path.join(root, "sync", "families", `${id}.jsonl`), `${JSON.stringify({ version: 9, id })}\n`); }, 409, "lesson_newer", /newer version of OrbiTutor/],
	];
	for (const [name, damage, status, code, message] of refused) {
		it(`${name}: the delete answers with a clear message, and the lesson stays`, async () => {
			const id = lesson("Tides");
			damage(id);
			const { error } = console;
			console.error = () => undefined;
			const response = await deleteChatRoute(new Request("http://x?mode=delete-nodes"), params({ id })).finally(() => { console.error = error; });
			const body = (await response.json()) as { error: string; code: string };
			assert.deepEqual([response.status, body.code], [status, code]);
			assert.match(body.error, message);
			assert.ok(!body.error.includes(root));
			assert.ok(chatStore.getChat(id));
		});
	}
	it("a full disk: the delete answers 507 with a clear message, and the lesson stays", async () => {
		const id = lesson("Tides");
		// The gates of the delete have an `await`, so the fault is on the synchronous part.
		const { moveChatsToTrash } = await import("../src/server/trash.ts");
		assert.throws(() => withDiskError("ENOSPC", (name) => name === "writeFileSync", () => moveChatsToTrash([id], "delete-nodes")), (error: Error & { status: number }) => error.status === 507 && /Free some space/.test(error.message));
		assert.ok(chatStore.getChat(id));
		assert.equal(syncStore.listTrash().length, 0);
	});
	it("one unreadable lesson in a selection stops the delete before the first change", () => {
		const [good, bad, last] = [lesson("Good"), lesson("Bad"), lesson("Last")];
		fs.mkdirSync(path.join(root, "sync", "families"), { recursive: true });
		fs.writeFileSync(path.join(root, "sync", "families", `${bad}.jsonl`), "{");
		const { error } = console;
		console.error = () => undefined;
		try {
			assert.throws(() => deleteSources({ sourceIds: [good, bad], folderIds: [], deleteSessions: true }), { code: "lesson_unreadable", status: 409 });
			// The damaged lesson is in the middle, so each sequence has a good lesson before it.
			for (const ids of [[good, bad, last], [last, bad, good]]) assert.throws(() => moveChatsToTrash(ids, "delete-nodes"), { code: "lesson_unreadable" });
		} finally {
			console.error = error;
		}
		assert.ok(chatStore.getChat(good) && chatStore.getChat(bad) && chatStore.getChat(last));
	});
	it("two versions of one lesson in one selection both go to the Trash", () => {
		const { copy } = twoVersions();
		const { sources } = deleteSources({ sourceIds: [L, copy], folderIds: [], deleteSessions: true });
		assert.deepEqual([sources.filter((s) => s.kind === "chat"), syncStore.listTrash().length], [[], 2]);
	});
	it("one idea, a note and the ideas of a kept lesson go on the removal list", () => {
		const id = lesson("Kept");
		graphStore.upsertSource({ id: "src_1", filePath: "a.md", importedAt: iso(NOW) });
		for (const line of [node("one", [[id, "m"]]), node("two", [[id, "m"]]), node("three", [["src_1", ""]]), node("both", [["src_1", ""], ["other", "k"]])]) graphStore.appendNode(line);
		graphStore.appendChain({ id: "arg_1", premises: ["one"], conclusion: "two", createdAt: iso(NOW), provenance: [{ chatId: id, messageId: "m" }] });
		assert.ok(deleteGraphNode("one").ok);
		assert.deepEqual(syncStore.readRemoved(), { ids: ["one", "arg_1"], notes: [] });
		deleteSources({ sourceIds: ["src_1"], folderIds: [], deleteSessions: false });
		assert.deepEqual(syncStore.readRemoved(), { ids: ["one", "arg_1", "three"], notes: [{ id: "src_1", importedAt: iso(NOW) }] });
		deleteSources({ sourceIds: [id], folderIds: [], deleteSessions: false });
		assert.deepEqual([syncStore.readRemoved().ids, !!chatStore.getChat(id), graphStore.readNodes().map((line) => line.id)], [["one", "arg_1", "three", "two"], true, ["both"]]);
	});
	it("a link to an idea that a delete hides during the audit makes a new idea", async () => {
		const [gone, kept] = [lesson("Gone"), lesson("Kept")];
		for (const line of [node("n_gone", [[gone, "m"]]), node("n_kept", [[kept, "m"]])]) graphStore.appendNode(line);
		const engine = (name: string, reply: () => object | Promise<object>) => {
			const faux = createFauxCore({});
			faux.setResponses([async () => fauxAssistantMessage([fauxToolCall(name, (await reply()) as never)])]);
			return { model: faux.getModel(), streamFn: faux.streamSimple };
		};
		const propositions = ["p1", "p2"].map((id) => ({ id, name: `Again ${id}`, statement: "An idea.", messageId: "t" }));
		chatStore.saveMessages(kept, [user("m"), quiz("t", "a", T0)]);
		await createExtractionPipeline({
			chatStore, graphStore, shownGraphStore,
			extractor: engine("submit_findings", () => ({ propositions, chains: [] })),
			auditor: engine("submit_review", async () => {
				await deleteChatSession(gone, "delete-nodes");
				return { links: [{ id: "p1", linkTo: "n_gone" }, { id: "p2", linkTo: "n_kept" }] };
			}),
		}).runExtraction(kept);
		const shown = shownGraphStore.readNodes();
		assert.deepEqual(shown.map((line) => line.name), ["n_kept", "Again p1", "Again p2"]);
		assert.deepEqual([shown[2]!.id, new Set(shown.map((line) => line.id)).size], ["n_kept", 2]);
		assert.equal(graphStore.readNodes().find((line) => line.id === "n_gone")!.provenance.length, 1);
	});
	it("new places of the shown ideas keep the places of the hidden ones", async () => {
		const id = lesson("Tides");
		for (const line of [node("hidden", [[id, "m"]]), node("shown", [["other", "k"]])]) graphStore.appendNode(line);
		graphStore.writePositions({ hidden: { x: 1, y: 2 }, shown: { x: 3, y: 4 } });
		await deleteChatSession(id, "delete-nodes");
		commitPositions({ shown: { x: 5, y: 6 } });
		assert.deepEqual(graphStore.readPositions(), { hidden: { x: 1, y: 2 }, shown: { x: 5, y: 6 } });
	});
});

const FILES = ["nodes.jsonl", "chains.jsonl", "sessions.jsonl", "coverage.jsonl", "sources.json", "positions.json", "render-settings.json", "format.json"] as const;

describe("what leaves the server", () => {
	it("no route and no view gives the id of a device", async () => {
		const mark = { carrier: "phone-1", relayed: true as const };
		const side = { ...thread("s1", "m", ["q"]), ...mark, messages: [{ ...thread("s1", "m", ["q"]).messages[0]!, ...mark }] } as SideChatThread;
		syncStore.updateFamily(L, () => newFamily(L, [version([user("m")], { ...mark, turns: [{ ...turn("t", "m"), ...mark }] as never, extractions: [{ ...extraction(1), ...mark }] as never, sideChats: [side] })]));
		graphStore.appendNode({ ...node("n", [[L, "m"]]), ...mark } as GraphNode);
		syncStore.startGraphSync();
		graphStore.upsertSource({ id: "src_1", filePath: "a.md", importedAt: iso(NOW), ...mark } as NotesSource);
		graphStore.appendCoverage({ chatId: L, fp: "f", tokens: 1, foldedAt: iso(NOW), ...mark } as CoverageEntry);
		graphStore.appendCheckpoint({ chatId: L, foldedAt: iso(NOW), ...mark } as SessionCheckpoint);
		const plugin = createPluginLearningData({ directory: root, chatStore, graphStore: shownGraphStore, isBusy: () => false, isCompacting: () => false, readMetadata: () => ({ some: "settings, with no device" }) });
		assert.match(JSON.stringify([graphStore.readCoverage(), graphStore.readCheckpoints()]), /phone-1.*phone-1/);
		const texts = [
			...(await Promise.all(["", "?view=stats"].map(async (query) => (await getChatRoute(new Request(`http://x/${query}`), params({ id: L }))).text()))),
			await (await getSideChats(new Request("http://x"), params({ id: L }))).text(),
			JSON.stringify([shownGraphStore.readNodes(), shownGraphStore.readSources(), chatStore.listChats()]),
			JSON.stringify([plugin.listSessions(), plugin.getSession(L), plugin.graph()]),
			...FILES.map((name) => `${name}: ${JSON.stringify(plugin.readGraphFile(name))}`),
		];
		for (const text of texts) {
			assert.ok(text.length > 15);
			assert.doesNotMatch(text, /phone-1|carrier|relayed/);
		}
	});
});

describe("the invert switch", () => {
	it("does not remove a message that arrives during its request", async () => {
		const { id } = chatStore.createChat("Demo");
		const steer = buildSubagentSteer({ id: "j", kind: "demo", toolCallId: "c" }, { title: "T", html: "<p>x</p>", tested: true });
		chatStore.saveMessages(id, [steer]);
		const body = new ReadableStream({
			start(controller) {
				setTimeout(() => {
					chatStore.saveMessages(id, [steer, user("late")]);
					controller.enqueue(new TextEncoder().encode(JSON.stringify({ input: { messageId: steer.id, inverted: true } })));
					controller.close();
				}, 5);
			},
		});
		const response = await invert(new Request("http://x", { method: "POST", body, duplex: "half" } as RequestInit), params({ id }));
		assert.equal(response.status, 200);
		assert.deepEqual(chatStore.getChat(id)!.messages.map((m) => m.id), [steer.id, "late"]);
	});
});

describe("the start of the app", () => {
	it("completes a stopped write, and its timers stop with the function that it gives", () => {
		const { id } = chatStore.createChat("Tides");
		chatStore.saveMessages(id, [user("m")]);
		return import("../src/server/trash.ts").then(({ moveChatsToTrash }) => {
			assert.throws(() => withDiskError("EPERM", (name, file) => name === "unlinkSync" && file.endsWith(`${id}.json`), () => moveChatsToTrash([id], "delete-nodes")), { status: 500 });
			assert.ok(fs.existsSync(path.join(PATHS.chats, `${id}.json`)));
			const stop = startTrash();
			stop();
			assert.equal(fs.existsSync(path.join(PATHS.chats, `${id}.json`)), false);
			assert.equal(syncStore.listTrash().length, 1);
		});
	});
});
