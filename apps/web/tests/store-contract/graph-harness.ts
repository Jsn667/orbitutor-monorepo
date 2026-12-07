/**
 * The graph family's contract harness: what the adapter-parameterized cases
 * (graph-cases.ts, graph-meta-cases.ts, graph-parity.ts) need from an
 * adapter. tests/store-contract-graph.test.ts builds one over the fs
 * adapters and one over the Postgres adapters.
 */
import type { Stores } from "../../src/server/hosted/active-stores.ts";

export type GraphFamilyStores = Pick<Stores, "graphStore" | "graphFormatStore" | "renderSettingsStore" | "sourceOrganizationStore">;

export type LedgerName = "nodes" | "chains" | "checkpoints" | "coverage";

export interface GraphHarness {
	name: "fs" | "pg";
	/** Start from an empty graph family (fs: an empty graph dir; pg: a new user). */
	reset(): Promise<void>;
	/** The stores to call now (pg: replaced by reload()). */
	stores(): GraphFamilyStores;
	/** Make everything written so far durable and read it back as a fresh
	 * load would (fs: nothing to do; pg: flush, then load again). */
	reload(): Promise<void>;
	/** Persist one raw ledger line (any JSON value), bypassing the store's
	 * writer, then reload. */
	injectLine(ledger: LedgerName, value: unknown): Promise<void>;
	/** Persist a raw format stamp, then reload. */
	setFormatStamp(version: number): Promise<void>;
	/** The persisted format stamp's version, or null when nothing is stamped. */
	formatStamp(): Promise<number | null>;
	/** Each ledger's persisted lines as text, in order (after a flush). */
	persistedLines(ledger: LedgerName): Promise<string[]>;
}
