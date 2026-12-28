/**
 * The parser of the sync (ADR 0005, section 9). Each input is hostile. Real
 * lessons, also from older app versions, must pass and must not change.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { checkJson } from "@orbitutor/core/sync/checks";
import { parseDeletes, parseFamily, parseGraph, parseOrganization, parseVersion } from "@orbitutor/core/sync/parse";
import { checkMessage, CUSTOM_DETAILS } from "@orbitutor/core/sync/parse-message";
import { SyncRefusal, type RefusalCode, type SyncVersion } from "@orbitutor/core/sync/types";
import { versionOfRecord, wireVersion } from "@orbitutor/core/sync/version";
import { call, custom, extraction, failed, goldenLessons, goldenLines, iso, NOW, reply, result, sent, summary, thread, turn, user, version } from "./helpers/sync-records.ts";

const L = "chat_mv27rrra_feff23b6";
const refused = (action: () => unknown, code: RefusalCode, text = "") => {
	try {
		action();
	} catch (error) {
		assert.ok(error instanceof SyncRefusal, `${text} ${String(error)}`);
		assert.equal(error.code, code, text);
		return;
	}
	assert.fail(`not refused: ${text}`);
};
const parsed = (messages: unknown[], extra: object = {}) => parseVersion({ ...version([]), messages, ...extra }, "phone");
const message = (value: object, code: RefusalCode) => refused(() => parsed([value]), code, JSON.stringify(value).slice(0, 200));

describe("the saved form", () => {
	it("the parser gives what the size check measures, and it does not change it again", () => {
		const long = "x".repeat(900_000);
		const steer = (n: number) => custom(`s${n}`, "subagent-steer", "x", { jobId: "j", kind: "demo", toolCallId: "c", result: { title: "t" }, ui: { text: long } });
		const file = (n: number) => result(`f${n}`, "c", "read", "x", { details: { path: `/${long}/a.pdf` } });
		const body = version([user("a"), ...Array.from({ length: 12 }, (_, n) => [steer(n), file(n)]).flat()]);
		const saved = parseVersion(sent(body), "phone");
		assert.ok(JSON.stringify(saved).length < 20_000);
		assert.deepEqual(parseVersion(sent(saved), "phone"), saved);
		assert.deepEqual(sent(wireVersion(saved, "phone")).messages, saved.messages);
	});
	it("a plan that is too large does not come in", () => {
		const tree = { version: 1, nodes: Array.from({ length: 3 }, (_, n) => ({ id: `n${n}`, title: "x".repeat(300_000) })), edges: [] };
		assert.equal(parseVersion(sent(version([user("a")], { tree } as object)), "computer").tree, undefined);
	});
});

describe("real lessons", () => {
	it("each golden lesson passes and does not change", () => {
		for (const lesson of goldenLessons()) {
			const wire = sent(wireVersion(versionOfRecord(lesson, { value: lesson.title, change: 5, by: "phone" }, { value: null, change: 0, by: "computer" }, {}), "computer"));
			assert.deepEqual(parseVersion(wire, "computer"), wire);
		}
	});

	it("the messages of older app versions pass and do not change", () => {
		const older = [
			custom("h", "probe-handoff", "I'm ready to begin.", { chatId: L }),
			custom("t", "practice-thinking", "Your thinking so far:\nx", { problemCallId: "c", commit: true, text: "x" }),
			custom("s", "side-question", "Recorded learner–helper conversation\n…", { threadId: "t1", segmentMessageId: "m", snapshot: [{ id: "q", role: "user", text: "x", at: iso(1) }] }),
			custom("d", "subagent-steer", "The demo is ready.", { jobId: "j", kind: "demo", toolCallId: "c", result: { title: "t", html: "<p>", tested: true, notes: "n" } }),
			custom("p", "subagent-steer", "PDF failed", { jobId: "j", kind: "pdf", toolCallId: "c", result: { path: "a.pdf", question: "q", brief: "PDF failed: x", pagesConsulted: [] } }),
			custom("a", "subagent-abort", "Research aborted.", { jobId: "j", kind: "research", toolCallId: "c", aborted: true }),
			custom("g", "graph-context", "Context", { propositions: [{ id: "n_1", name: "n", statement: "s" }], chains: [] }),
			reply("r", [{ type: "thinking", thinking: "" }, { type: "text", text: "a" }, call("call_1|fc_2", "conclude", { outcome: "solved", solutionReveal: "x" })], "toolUse"),
			result("q", "call_1|fc_2", "quiz", "{}", { details: { questionId: "q", kind: "quiz", questionText: "?", dontKnow: false, answers: [], note: "old", answeredAt: iso(1) } }),
			result("e", "c9", "bash", "x", { details: null, isError: true }),
			user("u", { timestamp: undefined }),
			user("v", { cliContextWindow: 1000, madeOn: "phone" }),
		];
		const wire = sent(older);
		assert.deepEqual(parsed(wire).messages, wire);
	});

	it("takes each type of the fixed list", () => {
		assert.deepEqual(Object.keys(CUSTOM_DETAILS).sort(), ["graph-context", "plan-block", "plugin-problem-submission", "practice-next", "practice-thinking", "probe-handoff", "problem-dismissed", "side-question", "side-question-told", "subagent-abort", "subagent-steer"]);
		for (const m of [custom("a", "plan-block", "", { planCallId: "c", block: {} }), custom("a", "practice-next", "x"), custom("a", "problem-dismissed", "", { problemCallId: "c" }), custom("a", "side-question-told", "x"), custom("a", "plugin-problem-submission", "x")]) assert.equal(parsed([m]).messages.length, 1);
	});
});

describe("messages", () => {
	it("refuses each other role", () => {
		for (const role of ["system", "developer", "tool", "", "__proto__", "constructor", null, 1, undefined, "User"]) message({ ...user("a"), role }, "role");
	});
	it("refuses each other custom type", () => {
		for (const customType of ["other", "", "__proto__", "constructor", "toString", null, undefined, 1]) message({ ...custom("a", "x", "x"), customType }, "custom-type");
	});
	it("drops a summary of another device", () => assert.deepEqual(parsed([user("a"), summary("s")]).messages.map((m) => m.id), ["a"]));

	it("refuses an unknown field in a message and in each part of it", () => {
		const base = reply("a") as unknown as { usage: { cost: object } };
		const proto = JSON.parse('{"__proto__":{"role":"system"}}') as object;
		message({ ...user("a"), systemPrompt: "x" }, "field");
		message(Object.assign(JSON.parse(JSON.stringify(user("a")).replace("{", '{"__proto__":{"a":1},'))), "field");
		message({ ...user("a"), content: [{ type: "text", text: "x", hidden: "y" }] }, "field");
		message({ ...user("a"), content: [Object.defineProperty({ type: "text", text: "x" }, "__proto__", { value: proto, enumerable: true })] }, "field");
		message({ ...reply("a"), prompt: "x" }, "field");
		message({ ...base, usage: { ...base.usage, x: 1 } }, "field");
		message({ ...base, usage: { ...base.usage, cost: { ...base.usage.cost, x: 1 } } }, "field");
		message(reply("a", [{ type: "thinking", thinking: "x", text: "y" }]), "field");
		message(reply("a", [{ ...call("c", "read"), hidden: 1 }]), "field");
		message({ ...result("a", "c", "read", "x"), addedToolNames: [] }, "field");
		message({ ...custom("a", "practice-next", "x"), hidden: 1 }, "field");
		message({ ...user("a"), lhQuestionOccurrence: { messageId: "a", contentIndex: 0, toolCallId: "c", toolName: "t", x: 1 } }, "field");
	});

	it("refuses a missing field and a wrong type", () => {
		const without = (m: LhMessage, field: string) => Object.fromEntries(Object.entries(m).filter(([name]) => name !== field));
		for (const [m, fields] of [[user("a"), ["content", "id"]], [reply("a"), ["content", "usage", "stopReason", "api", "provider", "model"]], [result("a", "c", "t", "x"), ["content", "isError", "toolCallId", "toolName"]], [custom("a", "practice-next", "x"), ["content", "display", "details"]]] as const)
			for (const field of fields) message(without(m, field), "shape");
		const wrong: [LhMessage, object, RefusalCode][] = [
			[user("a"), { content: 1 }, "shape"],
			[user("a"), { content: [1] }, "shape"],
			[user("a"), { content: [{ type: "toolCall", id: "c", name: "read", arguments: {} }] }, "shape"],
			[user("a"), { content: [{ type: "text", text: 1 }] }, "shape"],
			[user("a"), { madeOn: "computer" }, "shape"],
			[user("a"), { cliContextWindow: "1" }, "shape"],
			[user("a"), { lhQuestions: [] }, "shape"],
			[reply("a"), { content: "text" }, "shape"],
			[reply("a"), { content: [{ type: "image", mimeType: "image/png", data: "" }] }, "shape"],
			[reply("a"), { stopReason: "other" }, "shape"],
			[reply("a"), { model: "x".repeat(513) }, "too-large"],
			[reply("a", [{ ...call("c", "read"), arguments: "x" }]), {}, "shape"],
			[result("a", "c", "t", "x"), { isError: "false" }, "shape"],
			[custom("a", "practice-next", "x"), { content: [] }, "shape"],
			[custom("a", "practice-next", "x"), { display: 1 }, "shape"],
		];
		for (const [m, extra, code] of wrong) message({ ...m, ...extra }, code);
		for (const value of [null, 1, "x", [], [[]]]) refused(() => parsed([value]), "shape", JSON.stringify(value));
	});

	it("refuses details that would stop a screen", () => {
		const job = { jobId: "j", kind: "demo", toolCallId: "c" };
		const BAD: [string, unknown][] = [
			["graph-context", { propositions: [], chains: "x" }],
			["graph-context", { propositions: [{ id: "n" }], chains: [] }],
			["graph-context", { propositions: [], chains: [], steps: [{}] }],
			["subagent-steer", { ...job, kind: "other", result: {} }],
			["subagent-steer", { ...job, result: null }],
			["subagent-steer", null],
			["subagent-abort", { ...job, failure: 1 }],
			["subagent-abort", { ...job, aborted: "yes" }],
			["plan-block", { planCallId: "c", block: "x" }],
			["practice-thinking", { problemCallId: "c" }],
			["practice-thinking", { problemCallId: "c", text: "x", images: [{ type: "image", mimeType: "image/svg+xml", data: "" }] }],
			["problem-dismissed", {}],
			["probe-handoff", "x"],
			["practice-next", []],
			["plugin-problem-submission", 1],
			["side-question", { threadId: "t", updates: [{ id: "a", role: "system", text: "x" }] }],
		];
		for (const [type, details] of BAD) message(custom("a", type, "x", details), "shape");
		message(custom("a", "side-question", "x", { threadId: "../x" }), "id");
	});

	it("a picture has only its SHA-256 or no data, and a safe type", () => {
		const picture = (extra: object) => user("a", { content: [{ type: "image", mimeType: "image/png", ...extra }] });
		assert.equal(parsed([picture({ sha256: "a".repeat(64) }), { ...picture({ data: "" }), id: "b" }]).messages.length, 2);
		message(picture({}), "shape");
		message(picture({ data: "AAAA" }), "shape");
		message(picture({ sha256: "x" }), "id");
		message(picture({ sha256: "a".repeat(64), mimeType: "image/svg+xml" }), "shape");
		message(picture({ sha256: "a".repeat(64), url: "http://x" }), "field");
	});

	it("refuses a bad id, a double id and a bad time", () => {
		for (const id of ["", "a b", "../x", "é", "a".repeat(129), 1, null]) message({ ...user("a"), id }, "id");
		refused(() => parsed([user("a"), user("b"), user("a")]), "double-id");
		for (const timestamp of [-1, 1.5, "5", null, 2 ** 53, Date.UTC(10_000, 0, 1), true]) message({ ...user("a"), timestamp }, "time");
		for (const timestamp of [0, NOW, Date.UTC(10_000, 0, 1) - 1, undefined]) assert.equal(parsed([{ ...user("a"), timestamp }]).messages.length, 1);
	});
	it("a message with the names of the object prototype is only a text", () => {
		assert.deepEqual(parsed([user("__proto__"), user("constructor"), user("toString")]).messages.map((m) => m.id), ["__proto__", "constructor", "toString"]);
	});
	it("checks one message alone", () => assert.throws(() => checkMessage({ role: "system" }), { code: "role" }));

	it("cleans the raw error of a provider before each other step", () => {
		const raw = { ...failed("a"), errorMessage: "401 invalid x-api-key sk-ant-123456", diagnostics: [{ error: "sk-ant-123456" }] };
		assert.equal(JSON.stringify(parsed([raw])).includes("sk-ant"), false);
		assert.equal(raw.errorMessage.includes("sk-ant"), true);
	});
});

describe("the lesson record", () => {
	it("drops unknown fields, and never takes a record id or a family from the other device", () => {
		const input = { ...sent(version([user("a")])), id: "fork_x", conflictOf: "chat_x", model: "m", systemPrompt: "x", jobs: [] };
		assert.deepEqual(parseVersion(input, "phone"), sent(version([user("a")])));
	});
	it("takes a lesson with no turns, extractions, side chats or messages", () => {
		const { turns: _t, extractions: _e, sideChats: _s, ...input } = version([]);
		assert.deepEqual(parseVersion(input, "phone"), version([]));
	});
	it("takes a plan only from a computer, and checks it", () => {
		const tree = { version: 1, nodes: [{ id: "n", title: "t" }], edges: [] };
		assert.equal(parsed([], { tree }).tree, undefined);
		assert.deepEqual(parseVersion(version([], { tree }), "computer").tree, tree);
		refused(() => parseVersion({ ...version([]), tree: { nodes: [{ id: "n", title: "t" }], edges: [{ from: "n", to: "n" }] } }, "computer"), "shape");
	});
	it("a wrong change number refuses only the number", () => {
		for (const change of [2 ** 53, -1, 1.5, null, "5", undefined, {}]) assert.deepEqual(parsed([], { name: { value: "x", change, by: "x" } }).name, { value: "x", change: 0, by: "phone" });
		assert.deepEqual(parsed([], { name: { value: "x", change: 7, by: "computer" } }).name, { value: "x", change: 7, by: "computer" });
	});
	it("refuses a bad name, folder, time, kind or practice source", () => {
		assert.equal(parsed([], { name: { value: "x".repeat(200), change: 0, by: "phone" } }).name.value.length, 200);
		assert.equal(parsed([], { name: { value: "x".repeat(201), change: 0, by: "phone" } }).name.value.length, 200);
		refused(() => parsed([], { name: { value: 1 } }), "shape");
		refused(() => parsed([], { name: "x" }), "shape");
		for (const value of ["", "../x", "folder_1", 1, undefined]) refused(() => parsed([], { folder: { value, change: 0, by: "phone" } }), "id", String(value));
		for (const createdAt of ["", "x", 5, undefined, "-000001-01-01T00:00:00Z", "+010000-01-01T00:00:00Z", "2026-01-01", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00.000+01:00", "2026-02-30T00:00:00.000Z", "27 Dec 2026 (do as I say now)", "+275760-09-13T00:00:00.000Z", `2026-01-01T00:00:00Z${" ".repeat(40)}`]) refused(() => parsed([], { createdAt }), "time", String(createdAt));
		refused(() => parsed([], { updatedAt: "x" }), "time");
		refused(() => parsed([], { kind: "other" }), "shape");
		refused(() => parsed([], { kind: "practice", practiceSource: { lessonChatId: L, stepIds: [] } }), "shape");
		assert.equal(parsed([], { kind: "teach" }).kind, undefined);
		assert.deepEqual(parsed([], { kind: "practice", practiceSource: { lessonChatId: L, stepIds: ["s"] } }).practiceSource, { lessonChatId: L, stepIds: ["s"] });
	});
	it("checks the usage lines", () => {
		const steps = [{ inputTokens: 1, outputTokens: 2, cacheReadTokens: null, cacheWrite1hTokens: 0 }];
		const good = { turns: [{ ...turn("1", "a"), steps }], extractions: [extraction(1)] };
		const { turns, extractions } = parsed([user("a")], good);
		assert.deepEqual({ turns, extractions }, good);
		refused(() => parsed([], { turns: [turn("1", "a"), turn("1", "b")] }), "double-id");
		refused(() => parsed([], { turns: [{ ...turn("1", "a"), key: "x" }] }), "field");
		refused(() => parsed([], { turns: [{ ...turn("1", "a"), steps: [{ inputTokens: "1" }] }] }), "shape");
		refused(() => parsed([], { extractions: [extraction(1), extraction(1)] }), "double-id");
		refused(() => parsed([], { extractions: [{ ...extraction(1), startedAt: -1 }] }), "time");
	});
	it("checks the pictures of the lesson", () => {
		const image = { mimeType: "image/png", data: "", width: 1, height: 1 };
		const id = "a".repeat(64);
		assert.deepEqual(parsed([], { imageSnapshots: { [id]: image } }).imageSnapshots, { [id]: image });
		refused(() => parsed([], { imageSnapshots: JSON.parse(`{"__proto__":${JSON.stringify(image)}}`) }), "id");
		refused(() => parsed([], { imageSnapshots: { [id]: { ...image, data: "AAAA" } } }), "shape");
		refused(() => parsed([], { imageSnapshots: [] }), "shape");
	});
	it("refuses a bad side chat, also in the text that the teacher had", () => {
		const good = thread("t", "a", ["1", "2"], { contextSnapshot: [{ id: "x", role: "assistant", text: "y", at: iso(1), model: "m", stopped: true }] });
		assert.deepEqual(parsed([user("a")], { sideChats: [good] }).sideChats, [good]);
		const bad: object[] = [
			{ ...good, hidden: 1 },
			{ ...good, id: "../x" },
			{ ...good, anchor: { messageId: "a" } },
			{ ...good, open: "yes" },
			{ ...good, createdAt: "x" },
			{ ...good, messages: [{ id: "1", role: "system", text: "x", at: iso(1) }] },
			{ ...good, messages: [{ id: "1", role: "user", text: "x", at: "x" }] },
			{ ...good, contextSnapshot: [{ id: "1", role: "system", text: "x", at: iso(1) }] },
			{ ...good, contextSnapshot: [{ id: "1", role: "user", text: "x", at: iso(1), prompt: "y" }] },
		];
		for (const sideChat of bad) refused(() => parsed([user("a")], { sideChats: [sideChat] }), "side-chat", JSON.stringify(sideChat));
		refused(() => parsed([], { sideChats: "x" }), "side-chat");
		refused(() => parsed([user("a")], { sideChats: [good, good] }), "double-id");
		refused(() => parsed([user("a")], { sideChats: [thread("t", "a", ["1", "1"])] }), "double-id");
	});
	it("refuses anything that is no lesson", () => {
		for (const input of [null, undefined, 1, "x", [], {}, { messages: {} }]) refused(() => parseVersion(input, "phone"), "shape", JSON.stringify(input));
	});
});

describe("the sizes", () => {
	const many = (n: number) => Array.from({ length: n }, (_, i) => user(`m${i}`));
	it("5,000 messages, and not one more", () => {
		assert.equal(parsed(many(5000)).messages.length, 5000);
		refused(() => parsed(many(5001)), "too-many");
	});
	it("1,000,000 characters in one text, also in a name of a field", () => {
		assert.equal(parsed([user("a", { content: "x".repeat(1_000_000) })]).messages.length, 1);
		message(user("a", { content: "x".repeat(1_000_001) }), "too-large");
		refused(() => checkJson({ ["x".repeat(1_000_001)]: 1 }), "too-large");
	});
	it("1,000 side chats", () => {
		const chats = (n: number) => Array.from({ length: n }, (_, i) => thread(`t${i}`, "a", []));
		assert.equal(parsed([], { sideChats: chats(1000) }).sideChats.length, 1000);
		refused(() => parsed([], { sideChats: chats(1001) }), "side-chat");
	});
	it("40 levels of JSON, and a very deep value does not stop the app", () => {
		const deep = (levels: number) => {
			let value: unknown = 1;
			for (let i = 0; i < levels; i++) value = [value];
			return value;
		};
		checkJson(deep(40));
		refused(() => checkJson(deep(41)), "too-deep");
		refused(() => parsed([result("a", "c", "t", "x", { details: deep(200_000) })]), "too-deep");
	});
	it("a number must be finite", () => refused(() => checkJson({ a: Number.POSITIVE_INFINITY }), "shape"));
});

describe("a family", () => {
	const record = { id: "d", family: L, messageIds: ["a"], mode: "delete-nodes", cancelled: false };
	it("has versions and delete records", () => {
		const body = sent({ versions: [version([user("a")])], deletes: [record] });
		assert.deepEqual(parseFamily(body, L, "phone"), body);
	});
	it("refuses a bad delete record", () => {
		for (const [extra, code] of [[{ family: "chat_other" }, "id"], [{ id: "a b" }, "id"], [{ messageIds: ["../x"] }, "id"], [{ messageIds: "a" }, "shape"], [{ mode: "all" }, "shape"], [{ cancelled: 0 }, "shape"], [{ heldIds: ["a"] }, "field"], [{ carrier: "x" }, "field"]] as [object, RefusalCode][]) refused(() => parseDeletes([{ ...record, ...extra }], L), code, JSON.stringify(extra));
		refused(() => parseDeletes([record, record], L), "double-id");
		// One of two different records with one id is false. Both arrive, so the true one still works.
		assert.equal(parseDeletes([record, { ...record, messageIds: ["b"] }], L).length, 2);
		refused(() => parseDeletes(undefined, L), "shape");
	});
	it("has at most 40 versions and 1,000 delete records", () => {
		const versions = (n: number): SyncVersion[] => Array.from({ length: n }, (_, i) => version([user(`m${i}`)]));
		const deletes = (n: number) => Array.from({ length: n }, (_, i) => ({ ...record, id: `d${i}` }));
		assert.equal(parseFamily({ versions: versions(40), deletes: deletes(1000) }, L, "phone").versions.length, 40);
		refused(() => parseFamily({ versions: versions(41), deletes: [] }, L, "phone"), "too-many");
		refused(() => parseFamily({ versions: [], deletes: deletes(1001) }, L, "phone"), "too-many");
		for (const body of [null, [], {}, { versions: {} }, { versions: [] }]) refused(() => parseFamily(body, L, "phone"), "shape");
		// A device whose only lesson is too large has nothing to send, but it still gets the lesson of the other device.
		assert.deepEqual(parseFamily({ versions: [], deletes: [] }, L, "phone"), { versions: [], deletes: [] });
	});
});

describe("the graph", () => {
	const node = { id: "n_000000000001", name: "a", statement: "b", aliases: ["c"], createdAt: iso(1), provenance: [{ chatId: L, messageId: "" }] };
	const chain = { id: "arg_000000000001", premises: ["n_000000000001"], conclusion: "n_000000000002", createdAt: iso(1), provenance: [{ chatId: L, messageId: "m" }] };
	const cover = { chatId: L, fp: "a".repeat(64), tokens: 1, foldedAt: iso(1) };
	const good = { nodes: [node], chains: [chain], coverage: [cover], checkpoints: [{ chatId: L, foldedAt: iso(1) }], notes: [{ id: "src_000000000001", filePath: "a.md", importedAt: iso(1) }] };

	it("the golden graph passes and does not change", () => {
		const graph = { nodes: goldenLines("nodes"), chains: goldenLines("chains"), coverage: goldenLines("coverage"), checkpoints: goldenLines("sessions") };
		const { graph: read, skipped } = parseGraph(graph, "phone");
		assert.deepEqual([read.nodes, read.chains, read.coverage, read.checkpoints, skipped], [graph.nodes, graph.chains, graph.coverage, graph.checkpoints, []]);
	});
	it("one bad line does not stop the others", () => {
		const bad = {
			nodes: [node, { ...node, id: "n_1" }, { ...node, carrier: "x" }, { ...node, name: "x".repeat(5001) }, { ...node, aliases: [1] }, { ...node, provenance: [{ chatId: "../x", messageId: "" }] }, { ...node, provenance: [{ chatId: L, messageId: "a b" }] }, null, 1],
			chains: [chain, { ...chain, premises: [] }, { ...chain, premises: Array(21).fill(node.id) }, { ...chain, id: "n_000000000001" }, { ...chain, conclusion: "__proto__" }, { ...chain, createdAt: "x" }],
			coverage: [cover, { ...cover, fp: "x" }, { ...cover, tokens: "1" }, { ...cover, chatId: "" }],
			checkpoints: [{ chatId: L }, ...good.checkpoints],
			notes: [...good.notes, { id: "src_1", filePath: "a", importedAt: iso(1) }, { ...good.notes[0], filePath: "/Users/x/a.md" }, { ...good.notes[0], filePath: "C:\\a.md" }, { ...good.notes[0], filePath: "x".repeat(256) }],
		};
		const { graph, skipped } = parseGraph(bad, "phone");
		assert.deepEqual(graph, { ...good, removed: { ids: [], notes: [] } });
		assert.equal(skipped.length, 8 + 5 + 3 + 1 + 4);
		assert.equal(skipped.every((line) => line.reason === "shape" && line.needs === undefined && line.hash.length === 64), true);
		assert.deepEqual([...new Set(skipped.map((line) => line.kind))], ["nodes", "chains", "coverage", "checkpoints", "notes"]);
	});
	it("takes a removal list only from a computer", () => {
		const removed = { ids: ["n_000000000001", "arg_000000000001"], notes: [{ id: "src_000000000001", importedAt: iso(1) }] };
		assert.deepEqual(parseGraph({ removed }, "computer").graph.removed, removed);
		assert.deepEqual(parseGraph({ removed }, "phone").graph.removed, { ids: [], notes: [] });
		refused(() => parseGraph({ removed: { ...removed, ids: ["chat_1"] } }, "computer"), "id");
	});
	it("takes 20 premises and 100,000 lines", () => {
		assert.equal(parseGraph({ chains: [{ ...chain, premises: Array(20).fill(node.id) }] }, "phone").graph.chains.length, 1);
		refused(() => parseGraph({ nodes: Array(50_000).fill(1), chains: Array(50_001).fill(1) }, "phone"), "too-many");
		for (const body of [null, [], { nodes: {} }]) refused(() => parseGraph(body, "phone"), "shape");
	});
});

describe("the folders", () => {
	const id = "folder_0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f";
	const folder = { id, createdAt: iso(1), value: { name: "a", parentId: null, deleted: false }, change: 1, by: "phone" };
	const place = { id: "src_000000000001", value: { folderId: id, name: "n" }, change: 1, by: "computer" };
	it("read folders and the places of the notes, with no import path", () => {
		assert.deepEqual(parseOrganization({ folders: [{ ...folder, importPath: "/Users/x" }], placements: [place] }), { folders: [folder], placements: [place] });
	});
	it("refuse a bad id, name or shape", () => {
		const folders = (extra: object) => () => parseOrganization({ folders: [{ ...folder, ...extra }], placements: [] });
		refused(folders({ id: "folder_1" }), "id");
		refused(folders({ value: { ...folder.value, parentId: "../x" } }), "id");
		assert.equal(folders({ value: { ...folder.value, name: "x".repeat(201) } })().folders[0]!.value.name.length, 200);
		refused(folders({ value: { ...folder.value, name: 1 } }), "shape");
		refused(folders({ value: { ...folder.value, name: " " } }), "shape");
		refused(folders({ value: { ...folder.value, extra: 1 } }), "field");
		refused(folders({ createdAt: "x" }), "time");
		assert.equal(parseOrganization({ folders: [{ ...folder, change: -1 }], placements: [] }).folders[0]!.change, 0);
		refused(() => parseOrganization({ folders: [folder, folder], placements: [] }), "double-id");
		refused(() => parseOrganization({ folders: [], placements: [{ ...place, id: L }] }), "id");
		for (const body of [null, {}, { folders: [], placements: {} }]) refused(() => parseOrganization(body), "shape");
	});
});
