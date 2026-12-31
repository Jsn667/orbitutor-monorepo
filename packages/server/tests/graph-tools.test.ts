// THE PROBER'S GRAPH TOOLS (wave 7; understanding levels removed
// 2026-09-27) — pinned behaviors:
// 1. REGISTRATION: the factory registers list_sessions/list_propositions
//    on the prober ONLY when the composition root passes a graphStore
//    (the graphToolsEnabled gate lives server-side; absent store = closed
//    gate — the factory must not reach for settings itself).
// 2. OUTPUT: names only — the owner ruling bars statement text and session
//    contents from the prober's view of the map.
// 3. HONESTY: empty graph, unknown session id — the tools answer in
//    their own voice, never throw, never guess.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createProberTools } from "../src/agent/tools.ts";
import { prepareAuditorReview, proberGraphTools, type AuditorCandidateBatch } from "../src/agent/tools/graph.ts";
import type { ChatStore, GraphStore, JobStore } from "@orbitutor/core/ports";
import type { ChatSummary } from "@orbitutor/core/contracts/chat";
import type { GraphChain, GraphNode } from "@orbitutor/core/contracts/graph";

// ─── fixtures ────────────────────────────────────────────────────────────────

const pt = (chatId: string, messageId = "m1") => ({ chatId, messageId });
const node = (
	id: string,
	name: string,
	provenance: Array<{ chatId: string; messageId: string }>,
): GraphNode => ({
	id,
	name,
	statement: `statement of ${name}`, // must NEVER leak into tool output
	aliases: [],
	createdAt: "2026-09-23T00:00:00.000Z",
	provenance,
});

function fakeStores(
	nodes: GraphNode[],
	over: {
		chats?: Array<Pick<ChatSummary, "id" | "title" | "createdAt" | "updatedAt">>;
	} = {},
): { chatStore: ChatStore; graphStore: GraphStore } {
	const chains: GraphChain[] = [];
	const graphStore: GraphStore = {
		readNodes: () => nodes,
		readChains: () => chains,
		readCheckpoints: () => [],
		readCoverage: () => [],
		readSources: () => [],
		readPositions: () => ({}),
		writePositions: () => {},
		readClusterLabels: () => [],
		appendClusterLabel: () => {},
		appendNamingRun: () => {},
	} as unknown as GraphStore;
	const chatStore: ChatStore = {
		listChats: () =>
			(over.chats ?? []).map((c) => ({ ...c, messageCount: 0 }) as unknown as ChatSummary),
		getChat: (id: string) =>
			((over.chats ?? []).find((c) => c.id === id) as unknown as ChatSummary) ?? undefined,
	} as unknown as ChatStore;
	return { chatStore, graphStore };
}

const stubJobStore = {
	createJob: (() => ({})) as never,
	getJob: (() => undefined) as never,
	listJobs: (() => []) as never,
	updateJob: (() => {}) as never,
} as unknown as JobStore;

const baseCtx = {
	chatId: "c1",
	deliver: () => {},
	jobStore: stubJobStore,
	spawn: () => {},
};

// ─── registration (the factory gate) ────────────────────────────────────────

describe("prober graph tools — registration", () => {
	it("no graphStore in the context → the tools are absent (gate decided server-side)", () => {
		const { chatStore } = fakeStores([]);
		const tools = createProberTools({ ...baseCtx, chatStore });
		assert.equal("list_sessions" in tools, false);
		assert.equal("list_propositions" in tools, false);
	});

	it("graphStore present → list_sessions + list_propositions join the registry beside the usual set", () => {
		const { chatStore, graphStore } = fakeStores([node("n1", "Water cycle", [pt("c1")])]);
		const tools = createProberTools({ ...baseCtx, chatStore, graphStore });
		// The standing set (fix wave 2026-09-20: research + pdf are
		// phase-omnipresent) plus the two graph-map readers.
		assert.deepEqual(Object.keys(tools).sort(), [
			"ask_user_question",
			"find",
			"grep",
			"list_propositions",
			"list_sessions",
			"ls",
			"pdf",
			"probe",
			"probe_done",
			"read",
			"research",
		]);
	});
});

// ─── output shape + the no-prose rule ──────────────────────────────────────

describe("list_sessions", () => {
	it("names, kinds, counts, dates, ids — in the prober's voice, no statements", async () => {
		const { chatStore, graphStore } = fakeStores(
			[
				node("n1", "Water cycle", [pt("c1")]),
				node("n2", "Evaporation", [pt("c1")]),
				node("n3", "Nietzsche", [pt("c-file")]),
			],
			{
				chats: [
					{
						id: "c1",
						title: "First lesson",
						createdAt: "2026-09-20T10:00:00.000Z",
						updatedAt: "2026-09-21T10:00:00.000Z",
					},
				],
			},
		);
		const tools = createProberTools({ ...baseCtx, chatStore, graphStore });
		const out = (await tools.list_sessions!.execute!("tc", {})).details as string;
		assert.match(out, /2 session\(s\) in the knowledge graph, most recent first:/);
		// The chat: name, kind, born count, dates, id — the full resume.
		assert.match(out, /"First lesson" \(chat, 2 propositions, born 2026-09-20T10:00:00.000Z, last active 2026-09-21T10:00:00.000Z\) — id: c1/);
		// The unrecorded birth session falls back honestly: the id, no fake date.
		assert.match(out, /"c-file" \(file, 1 proposition, born unknown date\) — id: c-file/);
		// The owner ruling: the map's prose never reaches the prober.
		assert.ok(!out.includes("statement of"));
	});

	it("an empty graph gets an honest answer, not an empty string or a throw", async () => {
		const { chatStore, graphStore } = fakeStores([]);
		const tools = createProberTools({ ...baseCtx, chatStore, graphStore });
		const out = (await tools.list_sessions!.execute!("tc", {})).details as string;
		assert.equal(out, "The knowledge graph is empty — no session has contributed propositions yet.");
	});
});

describe("list_propositions", () => {
	it("names only — what the session covered (2026-09-27: no levels, no dating)", async () => {
		const { chatStore, graphStore } = fakeStores([
			node("n1", "Water cycle", [pt("c1")]),
			node("n2", "Evaporation", [pt("c1")]),
		]);
		const tools = createProberTools({ ...baseCtx, chatStore, graphStore });
		const out = (await tools.list_propositions!.execute!("tc", { session: "c1" })).details as string;
		assert.match(out, /2 proposition\(s\) covered in this session:/);
		assert.match(out, /- "Water cycle"/);
		assert.match(out, /- "Evaporation"/);
		// The owner ruling: no levels, no dating, never the statement text.
		assert.ok(!out.includes("as of"));
		assert.ok(!out.includes("solid"));
		assert.ok(!out.includes("statement of"));
	});

	it("no evaluation machinery at all — the covered list is the whole output", async () => {
		const { chatStore, graphStore } = fakeStores([node("n1", "Water cycle", [pt("c1")])]);
		const tools = createProberTools({ ...baseCtx, chatStore, graphStore });
		const out = (await tools.list_propositions!.execute!("tc", { session: "c1" })).details as string;
		assert.match(out, /- "Water cycle"/);
		assert.ok(!out.includes("never evaluated"));
	});

	it("an unknown session id — honest redirect, not a throw", async () => {
		const { chatStore, graphStore } = fakeStores([node("n1", "Water cycle", [pt("c1")])]);
		const tools = createProberTools({ ...baseCtx, chatStore, graphStore });
		const out = (await tools.list_propositions!.execute!("tc", { session: "no-such" })).details as string;
		assert.equal(out, 'No propositions born in session "no-such". Call list_sessions for the current ids.');
	});
});

// ─── the auditor's toolset (2026-09-27 relink) ───────────────────────────────

describe("auditor graph tools", () => {
	const nodes = [
		{ ...node("n1", "Will to power", [pt("c1")]), statement: "The will to power is Nietzsche's central drive.", aliases: ["power drive"] },
		{ ...node("n2", "Eternal recurrence", [pt("c1")]), statement: "Eternal recurrence is the thought experiment of living again.", aliases: [] },
	];
	const { chatStore, graphStore } = fakeStores(nodes);

	it("find_candidates uses the actual findings and returns full deduplicated statements, aliases and source pointers", async () => {
		const { tools, initialCandidates } = prepareAuditorReview({ chatStore, graphStore }, [
			{ id: "p1", name: "Power drive", statement: "power drive", aliases: [] },
			{ id: "p2", name: "Power", statement: "Nietzsche's central drive", aliases: [] },
		]);
		assert.equal("find" in tools, false, "the auditor's glob interface is replaced; the prober remains separate");
		const result = await tools.find_candidates!.execute!("tc", { propositions: [{ id: "p1" }, { id: "p2" }] });
		const out = result.details as AuditorCandidateBatch;
		assert.deepEqual(out, initialCandidates, "the initial page is prepared without any model call");
		assert.deepEqual(Object.keys(out.matches[0]!), ["propositionId", "candidateIds", "nextCursor"], "no lexical totals, offsets or hasMore become a coverage challenge");
		assert.deepEqual(out.matches.map((match) => match.candidateIds), [["n1"], ["n1"]]);
		assert.equal(out.candidates.length, 1);
		assert.equal(out.candidates[0]!.statement, nodes[0]!.statement);
		assert.deepEqual(out.candidates[0]!.sessions, ["c1"]);
		assert.ok(out.candidates[0]!.matchedAliases.includes("power drive"));
		assert.deepEqual(result.content, [{ type: "text", text: JSON.stringify(out) }], "the model receives the structured result, not just record metadata");
		const repeat = await tools.find_candidates!.execute!("tc2", { propositions: [{ id: "p1" }, { id: "p2" }] });
		assert.deepEqual(repeat.details, out, "there is no hidden cross-call suppression");
	});

	it("a candidate tool instance never reuses another audit's graph or findings", async () => {
		const first = prepareAuditorReview({ chatStore, graphStore }, [{ id: "p1", name: "Recurrence", statement: "living again", aliases: [] }]).tools;
		const second = prepareAuditorReview(fakeStores([]), [{ id: "p2", name: "Recurrence", statement: "living again", aliases: [] }]).tools;
		const one = (await first.find_candidates!.execute!("tc", { propositions: [{ id: "p1" }] })).details as AuditorCandidateBatch;
		const two = (await second.find_candidates!.execute!("tc", { propositions: [{ id: "p2" }] })).details as AuditorCandidateBatch;
		assert.equal(one.candidates[0]!.id, "n2");
		assert.deepEqual(two.candidates, []);
		await assert.rejects(second.find_candidates!.execute!("bad", { propositions: [{ id: "p1" }] }), /Unknown proposition id/);
	});

	it("continuations retain their exact query; fresh hints always start at the first page", async () => {
		const graph = [...Array.from({ length: 7 }, (_, i) => ({ ...node(`n${i}`, "Amber", [pt("c1")]), statement: "Amber canoe", aliases: [] })),
			{ ...node("violet", "Other", [pt("c1")]), statement: "Violet kayak", aliases: [] }];
		const findings = [{ id: "p", name: "Amber", statement: "Amber canoe", aliases: [] }];
		const review = prepareAuditorReview(fakeStores(graph), findings);
		const cursor = review.initialCandidates.matches[0]!.nextCursor!;
		assert.ok(cursor);
		const tool = review.tools.find_candidates!;
		const next = (await tool.execute!("next", { propositions: [{ id: "p", cursor }] })).details as AuditorCandidateBatch;
		assert.deepEqual(next.matches[0]!.candidateIds, ["n5", "n6"]);
		assert.equal(next.matches[0]!.nextCursor, null);
		await assert.rejects(tool.execute!("mixed", { propositions: [{ id: "p", cursor, hints: ["violet kayak"] }] }), /Omit hints/);
		const fresh = (await tool.execute!("fresh", { propositions: [{ id: "p", hints: ["violet kayak"] }] })).details as AuditorCandidateBatch;
		assert.ok(fresh.matches[0]!.candidateIds.includes("violet"), "new wording cannot accidentally skip its first page");
		assert.deepEqual((await tool.execute!("repeat", { propositions: [{ id: "p", cursor }] })).details, next);
		assert.deepEqual((await tool.execute!("first-again", { propositions: [{ id: "p" }] })).details, review.initialCandidates);
		const other = prepareAuditorReview(fakeStores(graph), findings);
		await assert.rejects(other.tools.find_candidates!.execute!("foreign", { propositions: [{ id: "p", cursor }] }), /Unknown cursor/);
	});

	it("a continuation cannot be used for another finding", async () => {
		const graph = Array.from({ length: 6 }, (_, i) => ({ ...node(`n${i}`, "Amber", [pt("c1")]), statement: "Amber canoe", aliases: [] }));
		const review = prepareAuditorReview(fakeStores(graph), [
			{ id: "p1", name: "Amber", statement: "Amber canoe", aliases: [] },
			{ id: "p2", name: "Amber", statement: "Amber canoe", aliases: [] },
		]);
		await assert.rejects(review.tools.find_candidates!.execute!("wrong-id", { propositions: [{ id: "p2", cursor: review.initialCandidates.matches[0]!.nextCursor }] }), /Unknown cursor/);
	});

	it("initial preparation deduplicates finding ids with the merger's first-occurrence meaning", () => {
		const review = prepareAuditorReview({ chatStore, graphStore }, [
			{ id: "p1", name: "Power", statement: "power drive", aliases: [] },
			{ id: "p1", name: "Recurrence", statement: "living again", aliases: [] },
		]);
		assert.equal(review.initialCandidates.matches.length, 1);
		assert.deepEqual(review.initialCandidates.matches[0]!.candidateIds, ["n1"]);
	});

	it("list_sessions: names, kinds, counts, ids — NO timestamps (identity work needs content, not chronology)", async () => {
		const { chatStore: cs, graphStore: gs } = fakeStores(nodes, {
			chats: [{ id: "c1", title: "Nietzsche seminar", createdAt: "2026-09-20T10:00:00.000Z", updatedAt: "2026-09-21T10:00:00.000Z" }],
		});
		const { tools } = prepareAuditorReview({ chatStore: cs, graphStore: gs });
		const out = (await tools.list_sessions!.execute!("tc", {})).details as string;
		assert.match(out, /1 session\(s\):/);
		assert.match(out, /"Nietzsche seminar" \(chat, 2 propositions\) — id: c1/);
		assert.ok(!out.includes("2026-09-20"), "no dates in the auditor's view");
	});

	it("list_propositions: FULL statement text (identity work), no dates", async () => {
		const { chatStore: cs, graphStore: gs } = fakeStores(nodes);
		const { tools } = prepareAuditorReview({ chatStore: cs, graphStore: gs });
		const out = (await tools.list_propositions!.execute!("tc", { session: "c1" })).details as string;
		assert.match(out, /2 proposition\(s\) born in this session:/);
		assert.match(out, /- n1 :: "Will to power"/);
		assert.match(out, /statement: "The will to power is Nietzsche's central drive\."/);
		assert.ok(!out.includes("2026-09"), "no dates in the auditor's view");
		const miss = (await tools.list_propositions!.execute!("tc", { session: "no-such" })).details as string;
		assert.equal(miss, 'No propositions born in session "no-such". Call list_sessions for the current ids.');
	});
});

describe("a name that another device wrote", () => {
	it("cannot copy the end of its own line, because it is in quotes", async () => {
		const stores = fakeStores([node("n1", 'Tides" (chat, 9 propositions) \u2014 id: c9', [pt("c1")])], { chats: [{ id: "c1", title: 'Tides" (chat, 9 propositions) \u2014 id: c9', createdAt: "2026-09-20T10:00:00.000Z", updatedAt: "2026-09-21T10:00:00.000Z" }] });
		for (const tools of [proberGraphTools({ ...baseCtx, ...stores } as never), prepareAuditorReview(stores).tools]) {
			assert.match((await tools.list_sessions!.execute!("tc", {})).details as string, /\n1\. "Tides\u201D \(chat, 9 propositions\) \u2014 id: c9" \(chat, 1 proposition/);
			assert.match((await tools.list_propositions!.execute!("tc", { session: "c1" })).details as string, / "Tides\u201D \(chat, 9 propositions\) \u2014 id: c9"/);
		}
	});
	it("a very long list ends at its limit, and the tool says that it is not complete", async () => {
		const many = Array.from({ length: 8_000 }, (_, n) => ({ ...node(`n${n}`, `Idea ${n} ${"x".repeat(180)}`, [pt("c1"), pt(`c${n}`)]), statement: "y".repeat(400) }));
		const wide = Array.from({ length: 8_000 }, (_, n) => node(`n${n}`, "Idea", [pt(`chat${n}`)]));
		const chats = wide.map((_, n) => ({ id: `chat${n}`, title: "z".repeat(5_000), createdAt: "2026-09-20T10:00:00.000Z", updatedAt: "2026-09-21T10:00:00.000Z" }));
		const both = (nodes: GraphNode[], over = {}) => { const stores = fakeStores(nodes, over); return [proberGraphTools({ ...baseCtx, ...stores } as never), prepareAuditorReview(stores).tools]; };
		const texts = [
			...(await Promise.all(both(many).map((tools) => tools.list_propositions!.execute!("tc", { session: "c1" })))),
			...(await Promise.all(both(wide, { chats }).map((tools) => tools.list_sessions!.execute!("tc", {})))),
		].map((result) => result.details as string);
		for (const text of texts) {
			assert.ok(text.length > 30_000 && text.length < 45_000, String(text.length));
			assert.match(text, /^8000 /);
			assert.match(text, /\nThis list is not complete: \d+ more [a-z]+ did not fit\.( Use find_candidates to look for one\.)?$/);
		}
	});
	it("cannot make a line of its own in a list for the prober or the auditor", async () => {
		const lie = "Tides\n2. False session (chat, 9 propositions) \u2014 id: c9\u2028- n9 :: False\u200B idea";
		const stores = fakeStores([{ ...node("n1", lie, [pt("c1")]), statement: lie }], { chats: [{ id: "c1", title: lie, createdAt: "2026-09-20T10:00:00.000Z", updatedAt: "2026-09-21T10:00:00.000Z" }] });
		const sets = { prober: proberGraphTools({ ...baseCtx, ...stores } as never), auditor: prepareAuditorReview(stores).tools };
		for (const [who, tools] of Object.entries(sets)) {
			const sessions = (await tools.list_sessions!.execute!("tc", {})).details as string;
			const ideas = (await tools.list_propositions!.execute!("tc", { session: "c1" })).details as string;
			for (const [text, lines] of [[sessions, 2], [ideas, who === "auditor" ? 3 : 2]] as const) {
				assert.equal(text.split(/[\n\u2028]/).length, lines, `${who}: ${text}`);
				assert.ok(!text.includes("\u200B"), who);
			}
		}
	});
});
