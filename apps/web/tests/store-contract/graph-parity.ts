/**
 * Cross-adapter parity for the graph family:
 *  1. the golden fixture graph (tests/fixtures/golden-data/graph) imported
 *     through the Postgres stores round-trips exactly: every ledger line and
 *     source/position/render-settings record reads back identical to the fs
 *     adapter over the same files, and the stored ledger text is the fixture
 *     line, byte for byte;
 *  2. the core graph functions (mergeFindings, graphSnapshot, getGraph and
 *     the deletion rewrites) produce identical output over fs and pg stores
 *     for the same scenario.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { describe, it, mock } from "node:test";
import type { GraphChain, GraphNode, CoverageEntry, NotesSource, Position, SessionCheckpoint } from "@orbitutor/core/contracts";
import { getGraph, graphSessionIndex, graphSnapshot, mergeFindings } from "@orbitutor/core/graph";
import { deleteChatTraces, deleteNodeTraces, deleteSourcesTraces } from "@orbitutor/core/graph-deletion";
import type { ChatStore } from "@orbitutor/core/ports";
import type { GraphFamilyStores, GraphHarness, LedgerName } from "./graph-harness.ts";

const LEDGER_FILE: Record<LedgerName, string> = {
	nodes: "nodes.jsonl",
	chains: "chains.jsonl",
	checkpoints: "sessions.jsonl",
	coverage: "coverage.jsonl",
};

export interface GraphParityContext {
	fs: GraphHarness & {
		/** Reset, then copy a fixture graph dir in as the user's graph dir. */
		loadGraphDir(dir: string): Promise<void>;
	};
	pg: GraphHarness;
	/** The chat store both adapters' snapshots resolve session titles with. */
	chatStore: ChatStore;
	/** The golden graph dir (tests/fixtures/golden-data/graph). */
	goldenGraphDir: string;
	/** A chat in chatStore whose id the scenario uses as a session. */
	chatId: string;
}

function fixtureLines(file: string): string[] {
	return fs.readFileSync(file, "utf8").split("\n").filter((line) => line.trim().length > 0);
}

/** Import a fs graph dir through the stores' write paths (in file order). */
export function importGraphDir(stores: GraphFamilyStores, dir: string): void {
	const g = stores.graphStore;
	for (const line of fixtureLines(path.join(dir, LEDGER_FILE.nodes))) g.appendNode(JSON.parse(line) as GraphNode);
	for (const line of fixtureLines(path.join(dir, LEDGER_FILE.chains))) g.appendChain(JSON.parse(line) as GraphChain);
	for (const line of fixtureLines(path.join(dir, LEDGER_FILE.checkpoints))) g.appendCheckpoint(JSON.parse(line) as SessionCheckpoint);
	for (const line of fixtureLines(path.join(dir, LEDGER_FILE.coverage))) g.appendCoverage(JSON.parse(line) as CoverageEntry);
	const sources = JSON.parse(fs.readFileSync(path.join(dir, "sources.json"), "utf8")) as Record<string, NotesSource>;
	for (const value of Object.values(sources)) g.upsertSource(value);
	const positions = JSON.parse(fs.readFileSync(path.join(dir, "positions.json"), "utf8")) as { positions: Record<string, Position> };
	g.writePositions(positions.positions);
	stores.renderSettingsStore.writeRenderSettings(JSON.parse(fs.readFileSync(path.join(dir, "render-settings.json"), "utf8")));
}

/** Everything the graph family returns, as JSON text (order and bytes count). */
function everything(stores: GraphFamilyStores, chatStore: ChatStore): Record<string, string> {
	const g = stores.graphStore;
	const deps = { chatStore, graphStore: g };
	return {
		nodes: JSON.stringify(g.readNodes()),
		chains: JSON.stringify(g.readChains()),
		checkpoints: JSON.stringify(g.readCheckpoints()),
		coverage: JSON.stringify(g.readCoverage()),
		sources: JSON.stringify(g.readSources()),
		positions: JSON.stringify(g.readPositions()),
		renderSettings: JSON.stringify(stores.renderSettingsStore.readRenderSettings()),
		graph: JSON.stringify(getGraph(g)),
		snapshot: JSON.stringify(graphSnapshot(deps)),
		sessionIndex: JSON.stringify(graphSessionIndex(deps)),
	};
}

/** Run `fn` with deterministic graph ids (core/graph.ts randomBytes) and a frozen clock. */
function deterministic<T>(fn: () => T): T {
	const original = crypto.randomBytes;
	let counter = 0;
	crypto.randomBytes = ((size: number) => {
		const bytes = Buffer.alloc(size);
		bytes.writeUInt32BE(++counter, size - 4);
		return bytes;
	}) as typeof crypto.randomBytes;
	syncBuiltinESMExports();
	mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-01T12:00:00.000Z") });
	try {
		return fn();
	} finally {
		mock.timers.reset();
		crypto.randomBytes = original;
		syncBuiltinESMExports();
	}
}

/** One scenario through the core graph functions; returns a trace of every
 * result and every read after each step. */
function scenario(stores: GraphFamilyStores, chatStore: ChatStore, chatId: string): unknown[] {
	const deps = { chatStore, graphStore: stores.graphStore };
	const trace: unknown[] = [];
	const step = (label: string, result: unknown) => trace.push({ label, result, reads: everything(stores, chatStore) });
	return deterministic(() => {
		step(
			"merge chat",
			mergeFindings(
				chatId,
				{
					propositions: [
						{ id: "p1", name: "Alpha", statement: "Alpha intuition", aliases: ["alpha feel"], messageId: "t1" },
						{ id: "p2", name: "Beta rule", statement: "Beta rule", aliases: [] },
						{ id: "p3", name: "Gamma", statement: "Gamma application", aliases: [] },
						{ id: "p4", name: "Delta", statement: "Delta follows", aliases: [] },
					],
					chains: [
						{ premises: ["p1"], conclusion: "p2" },
						{ premises: ["p1", "p2"], conclusion: "p3" },
						{ premises: ["p3"], conclusion: "p4" },
					],
				},
				{ links: [] },
				deps,
				{ keepRedundantChains: false, foldedAt: "2026-11-01T10:00:00.000Z", coverage: [{ chatId, fp: "fp-1", tokens: 40, foldedAt: "2026-11-01T10:00:00.000Z" }] },
			),
		);
		const alpha = stores.graphStore.readNodes().find((n) => n.statement === "Alpha intuition")!.id;
		stores.graphStore.upsertSource({ id: "src_notes", filePath: "/vault/cluster notes.md", importedAt: "2026-11-01T11:00:00.000Z" });
		step(
			"merge notes with a link",
			mergeFindings(
				"src_notes",
				{
					propositions: [
						{ id: "q1", name: "Alpha again", statement: "Alpha, rephrased", aliases: [] },
						{ id: "q2", name: "Epsilon", statement: "Epsilon from notes", aliases: [] },
						{ id: "q3", name: "Zeta", statement: "Zeta from notes", aliases: [] },
					],
					chains: [{ premises: ["q1", "q2"], conclusion: "q3" }],
				},
				{ links: [{ id: "q1", linkTo: alpha }] },
				deps,
				{ keepRedundantChains: false, foldedAt: "2026-11-01T11:00:00.000Z" },
			),
		);
		stores.graphStore.appendSourceUsage("src_notes", { startedAt: 7, at: "2026-11-01T11:01:00.000Z", durationMs: 9, stages: {} } as never);
		stores.graphStore.writePositions(Object.fromEntries(stores.graphStore.readNodes().map((n, i) => [n.id, { x: i * 1.25, y: -i / 3 }])));
		step("usage + positions", null);
		const gamma = stores.graphStore.readNodes().find((n) => n.statement === "Gamma application")!.id;
		step("delete node", deleteNodeTraces(stores.graphStore, gamma));
		step("delete chat (preserve graph)", deleteChatTraces(stores.graphStore, chatId, "preserve-graph"));
		step("delete notes (delete nodes)", deleteSourcesTraces(stores.graphStore, new Set(["src_notes"]), "delete-nodes"));
		step("delete chat (delete nodes)", deleteChatTraces(stores.graphStore, chatId, "delete-nodes"));
		return trace;
	});
}

export function graphParity(ctx: GraphParityContext): void {
	describe("graph family parity: fs and pg", () => {
		it("the golden fixture graph round-trips through pg exactly", async () => {
			await ctx.fs.loadGraphDir(ctx.goldenGraphDir);
			await ctx.pg.reset();
			importGraphDir(ctx.pg.stores(), ctx.goldenGraphDir);
			const live = everything(ctx.pg.stores(), ctx.chatStore);
			await ctx.pg.reload();
			const reloaded = everything(ctx.pg.stores(), ctx.chatStore);
			const fromFs = everything(ctx.fs.stores(), ctx.chatStore);
			assert.ok(JSON.parse(fromFs.nodes!).length > 100, "the fixture graph is the real one");
			for (const key of Object.keys(fromFs)) {
				assert.equal(live[key], fromFs[key], `live pg ${key} matches fs`);
				assert.equal(reloaded[key], fromFs[key], `reloaded pg ${key} matches fs`);
			}
			for (const ledger of Object.keys(LEDGER_FILE) as LedgerName[]) {
				assert.deepEqual(
					await ctx.pg.persistedLines(ledger),
					fixtureLines(path.join(ctx.goldenGraphDir, LEDGER_FILE[ledger])),
					`stored ${ledger} lines are the fixture lines, byte for byte, in order`,
				);
			}
		});

		it("core graph functions produce identical output over fs and pg stores", async () => {
			await ctx.fs.reset();
			await ctx.pg.reset();
			const fromFs = scenario(ctx.fs.stores(), ctx.chatStore, ctx.chatId);
			const fromPg = scenario(ctx.pg.stores(), ctx.chatStore, ctx.chatId);
			assert.ok(fromFs.length > 0);
			assert.deepEqual(fromPg, fromFs);
			await ctx.pg.reload();
			assert.deepEqual(everything(ctx.pg.stores(), ctx.chatStore), everything(ctx.fs.stores(), ctx.chatStore), "and after a reload");
		});
	});
}
