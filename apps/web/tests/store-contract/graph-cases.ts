/**
 * GraphStore contract (core/ports.ts), run against every adapter. Moved here
 * from tests/graph.test.ts ("graph ledger store") and extended to the whole
 * port: append-order ledgers with strict reads, raw link-append lines, the
 * notes-source map, the layout ledger and the destructive rewrite seam.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { CoverageEntry, ExtractionRunUsage, GraphChain, GraphNode, NotesSource, SessionCheckpoint } from "@orbitutor/core/contracts";
import { getGraph } from "@orbitutor/core/graph";
import type { GraphHarness } from "./graph-harness.ts";

export const node = (id: string, over: Partial<GraphNode> = {}): GraphNode => ({
	id,
	name: `Name ${id}`,
	statement: `Statement ${id}`,
	aliases: [],
	createdAt: "2026-08-22T00:00:00.000Z",
	provenance: [{ chatId: "chat_c", messageId: "m1" }],
	...over,
});

export const chain = (id: string, premises: string[], conclusion: string): GraphChain => ({
	id,
	premises,
	conclusion,
	provenance: [{ chatId: "chat_c", messageId: "" }],
	createdAt: "2026-08-22T00:00:00.000Z",
});

export const checkpoint = (chatId: string, foldedAt = "2026-08-22T01:00:00.000Z"): SessionCheckpoint => ({ chatId, foldedAt });

export const coverage = (chatId: string, fp: string): CoverageEntry => ({ chatId, fp, tokens: 12, foldedAt: "2026-08-22T01:00:00.000Z" });

const usage = (startedAt: number): ExtractionRunUsage => ({
	startedAt,
	at: "2026-09-13T00:00:00.000Z",
	durationMs: 5,
	stages: {
		extractor: { model: "m", input: 1, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0 },
		auditor: { model: "m", input: 1, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0 },
	},
} as unknown as ExtractionRunUsage);

const source = (id: string, filePath = `/vault/${id}.md`): NotesSource => ({ id, filePath, importedAt: "2026-09-13T00:00:00.000Z" });

export function graphStoreContract(h: GraphHarness): void {
	describe(`GraphStore contract (${h.name})`, () => {
		beforeEach(() => h.reset());
		const g = () => h.stores().graphStore;

		it("an empty graph reads as nothing yet", async () => {
			for (const pass of ["live", "reloaded"]) {
				assert.deepEqual(g().readNodes(), [], pass);
				assert.deepEqual(g().readChains(), [], pass);
				assert.deepEqual(g().readCheckpoints(), [], pass);
				assert.deepEqual(g().readCoverage(), [], pass);
				assert.deepEqual(g().readSources(), [], pass);
				assert.deepEqual(g().readPositions(), {}, pass);
				await h.reload();
			}
		});

		it("round-trips every ledger in append order, and persists exactly the appended JSON", async () => {
			const nodes = [node("n_b"), node("n_a"), node("n_c", { aliases: ["c alias"] })];
			const chains = [chain("arg_2", ["n_b"], "n_a"), chain("arg_1", ["n_a", "n_b"], "n_c")];
			const checkpoints = [checkpoint("chat_2"), checkpoint("chat_1")];
			const entries = [coverage("chat_2", "fp2"), coverage("chat_1", "fp1")];
			// Interleaved appends: each ledger keeps its own order.
			for (let i = 0; i < 3; i++) {
				g().appendNode(nodes[i]!);
				if (chains[i]) g().appendChain(chains[i]!);
				if (checkpoints[i]) g().appendCheckpoint(checkpoints[i]!);
				if (entries[i]) g().appendCoverage(entries[i]!);
			}
			for (const pass of ["live", "reloaded"]) {
				assert.deepEqual(g().readNodes(), nodes, pass);
				assert.deepEqual(g().readChains(), chains, pass);
				assert.deepEqual(g().readCheckpoints(), checkpoints, pass);
				assert.deepEqual(g().readCoverage(), entries, pass);
				await h.reload();
			}
			assert.deepEqual(await h.persistedLines("nodes"), nodes.map((n) => JSON.stringify(n)));
			assert.deepEqual(await h.persistedLines("chains"), chains.map((c) => JSON.stringify(c)));
			assert.deepEqual(await h.persistedLines("checkpoints"), checkpoints.map((c) => JSON.stringify(c)));
			assert.deepEqual(await h.persistedLines("coverage"), entries.map((c) => JSON.stringify(c)));
		});

		it("round-trips lines and skips foreign-shaped lines (strict reads)", async () => {
			g().appendNode(node("n_storetest", { name: "Store test", statement: "Store test, elaborated." }));
			// A pre-name-pivot node (old schema: description, no name) is skipped.
			await h.injectLine("nodes", { id: "legacy", statement: "Legacy shape", description: "Old schema.", aliases: [], createdAt: "2026-08-22T00:00:00.000Z", provenance: [] });
			await h.injectLine("chains", { id: "arg_x", premises: [], conclusion: "n_storetest", provenance: [], createdAt: "x" });
			await h.injectLine("checkpoints", { chatId: "chat_c" });
			await h.injectLine("coverage", { chatId: "chat_c", fp: "fp", tokens: "12", foldedAt: "x" });
			await h.injectLine("nodes", ["not", "a", "record"]);
			const nodes = g().readNodes();
			assert.equal(nodes.length, 1);
			assert.equal(nodes[0]!.name, "Store test");
			assert.equal(nodes[0]!.statement, "Store test, elaborated.");
			assert.deepEqual(nodes[0]!.provenance, [{ chatId: "chat_c", messageId: "m1" }]);
			assert.deepEqual(g().readChains(), []);
			assert.deepEqual(g().readCheckpoints(), []);
			assert.deepEqual(g().readCoverage(), []);
			assert.equal((await h.persistedLines("nodes")).length, 3, "skipped lines stay stored, never rewritten by a read");
		});

		it("returns RAW node lines — repeated ids (link-appends) are each their own line; getGraph merges", async () => {
			const line = (msgId: string) => node("n_linktest", { name: "Link test", statement: `Phrasing ${msgId}`, provenance: [{ chatId: "chat_c", messageId: msgId }] });
			g().appendNode(line("m1"));
			g().appendNode(line("m2"));
			await h.reload();
			const lines = g().readNodes().filter((n) => n.id === "n_linktest");
			assert.equal(lines.length, 2, "the store returns raw lines, one per append");
			const merged = getGraph(g()).nodes.find((n) => n.id === "n_linktest")!;
			assert.equal(merged.statement, "Phrasing m1", "the FIRST line defines the node");
			assert.ok(merged.aliases.includes("Phrasing m2"), "later phrasings join the aliases");
			assert.deepEqual(merged.provenance.map((p) => p.messageId), ["m1", "m2"]);
		});

		it("reads return fresh objects: mutating a result or an appended record never changes the ledger", () => {
			const appended = node("n_fresh");
			g().appendNode(appended);
			appended.aliases.push("mutated after append");
			const first = g().readNodes();
			first[0]!.aliases.push("mutated after read");
			first.push(node("n_extra"));
			assert.deepEqual(g().readNodes(), [node("n_fresh")]);
			g().writePositions({ n_fresh: { x: 1, y: 2 } });
			g().readPositions().n_fresh!.x = 99;
			assert.deepEqual(g().readPositions(), { n_fresh: { x: 1, y: 2 } });
		});

		it("notes sources: upsert keeps the usage log, usage is idempotent per startedAt, delete counts removals", async () => {
			g().upsertSource(source("src_b"));
			g().upsertSource(source("src_a"));
			g().appendSourceUsage("src_b", usage(1));
			g().appendSourceUsage("src_b", usage(1)); // idempotent
			g().appendSourceUsage("src_b", usage(2));
			g().appendSourceUsage("src_missing", usage(3)); // no such source: no-op
			g().upsertSource(source("src_b", "/vault/renamed.md")); // re-import keeps the log
			for (const pass of ["live", "reloaded"]) {
				const all = g().readSources();
				assert.deepEqual(all.map((s) => s.id), ["src_b", "src_a"], `${pass}: insertion order, an upsert keeps its place`);
				const b = all.find((s) => s.id === "src_b")!;
				assert.equal(b.filePath, "/vault/renamed.md", pass);
				assert.deepEqual(b.extractions?.map((r) => r.startedAt), [1, 2], pass);
				await h.reload();
			}
			assert.equal(g().deleteSources(new Set()), 0);
			assert.equal(g().deleteSources(new Set(["src_missing"])), 0);
			assert.equal(g().deleteSources(new Set(["src_a", "src_missing"])), 1);
			await h.reload();
			assert.deepEqual(g().readSources().map((s) => s.id), ["src_b"]);
			g().upsertSource(source("src_a"));
			await h.reload();
			assert.deepEqual(g().readSources().map((s) => s.id), ["src_b", "src_a"], "a re-created source goes to the end");
			assert.equal(g().readSources().find((s) => s.id === "src_a")!.extractions, undefined, "a deleted source's log does not come back");
		});

		it("positions: the whole ledger is replaced, and only finite {x, y} read back", async () => {
			g().writePositions({ n_a: { x: 1.5, y: -2.25 }, n_b: { x: 0.1 + 0.2, y: 1e-300 } });
			await h.reload();
			assert.deepEqual(g().readPositions(), { n_a: { x: 1.5, y: -2.25 }, n_b: { x: 0.1 + 0.2, y: 1e-300 } }, "doubles round-trip exactly");
			g().writePositions({
				n_c: { x: 3, y: 4, extra: true } as never,
				n_nan: { x: Number.NaN, y: 1 },
				n_inf: { x: 1, y: Number.POSITIVE_INFINITY },
				n_bad: { x: "1", y: 2 } as never,
			});
			for (const pass of ["live", "reloaded"]) {
				assert.deepEqual(g().readPositions(), { n_c: { x: 3, y: 4 } }, pass);
				await h.reload();
			}
			g().writePositions({});
			await h.reload();
			assert.deepEqual(g().readPositions(), {});
		});

		it("rewriteLedgers replaces exactly the given ledgers; appends continue after the rewrite", async () => {
			g().appendNode(node("n_1"));
			g().appendNode(node("n_2"));
			g().appendChain(chain("arg_1", ["n_1"], "n_2"));
			g().appendCheckpoint(checkpoint("chat_1"));
			g().appendCoverage(coverage("chat_1", "fp1"));
			g().rewriteLedgers({ nodes: [node("n_2")], coverage: [] });
			g().appendNode(node("n_3"));
			for (const pass of ["live", "reloaded"]) {
				assert.deepEqual(g().readNodes(), [node("n_2"), node("n_3")], pass);
				assert.deepEqual(g().readChains(), [chain("arg_1", ["n_1"], "n_2")], `${pass}: absent keys leave their ledger untouched`);
				assert.deepEqual(g().readCheckpoints(), [checkpoint("chat_1")], pass);
				assert.deepEqual(g().readCoverage(), [], `${pass}: an empty array purges the ledger`);
				await h.reload();
			}
			g().rewriteLedgers({ chains: [], checkpoints: [checkpoint("chat_9")] });
			await h.reload();
			assert.deepEqual(g().readChains(), []);
			assert.deepEqual(g().readCheckpoints(), [checkpoint("chat_9")]);
			assert.deepEqual(await h.persistedLines("nodes"), [node("n_2"), node("n_3")].map((n) => JSON.stringify(n)));
		});
	});
}
