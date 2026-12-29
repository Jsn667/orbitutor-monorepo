/**
 * The graph-family FORMAT STAMP (schema-versioning wave, owner 2026-10-10):
 * data/graph/format.json — one sidecar versioning the whole graph dir
 * family (the four JSONL ledgers, sources.json, render-settings.json).
 * JSONL ledgers can't carry inline stamps without per-line bloat, and the
 * JSON files share the family's fate, so the stamp lives beside them.
 * positions.json is rebuildable (owner ruling) and needs no protection.
 *
 * The contract:
 *  - LAZY v1: NO sidecar = v1 (the pre-stamp world stays valid forever);
 *    the first graph-family WRITE creates it. Reads never write.
 *  - Honest refusal (owner: refuse-honestly ruling): a sidecar stamped
 *    NEWER than this build (the downgrade scenario — user reverted the
 *    app) makes graph-family reads THROW. Read-modify-write stores must
 *    never rewrite what they don't understand; a ledger store must never
 *    silently skip lines it can't interpret as current-format data.
 *
 *  - Version 2 (ADR 0005): the first sync of this data folder started. The
 *    lines have a saved hash and a mark, and the simplification must not erase
 *    an argument any more. An older app would do that, so it must refuse the
 *    graph. A folder that never syncs keeps version 1.
 *
 * Version constants: contracts/graph.ts CURRENT_GRAPH_FORMAT_VERSION, which the
 * web database uses too, and SYNCED_GRAPH_FORMAT_VERSION only for these files.
 */

import fs from "node:fs";
import path from "node:path";
import { GRAPH_FORMAT_FILE } from "#server/config.ts";
import { CURRENT_GRAPH_FORMAT_VERSION } from "@orbitutor/core/contracts/graph";
import { writeFileAtomicSync } from "./atomic-write.ts";

export const SYNCED_GRAPH_FORMAT_VERSION = 2;

function stampedVersion(): number | null {
	let raw: string;
	try {
		raw = fs.readFileSync(GRAPH_FORMAT_FILE, "utf-8");
	} catch {
		return null; // no sidecar — the lazy-v1 pre-stamp world
	}
	try {
		const parsed = JSON.parse(raw) as { version?: unknown };
		return typeof parsed.version === "number" && Number.isInteger(parsed.version) ? parsed.version : null;
	} catch {
		return null; // corrupt sidecar reads as unstamped (v1), not fatal
	}
}

/** READ-SIDE GUARD: throws when the data dir was written by a NEWER build.
 *  Called by every graph-family read — never writes (the golden fixtures
 *  pin reads as byte-identical). */
export function assertGraphFormat(): void {
	const v = stampedVersion();
	if (v !== null && v > SYNCED_GRAPH_FORMAT_VERSION) {
		throw new Error(
			`Graph data is stamped with format version ${v}, but this build understands only ${SYNCED_GRAPH_FORMAT_VERSION}. ` +
				"The app is older than its data — upgrade the app before touching the knowledge map.",
		);
	}
}

/** The sidecar as JSON (what plugins read as format.json), or null when
 *  there is none. A sidecar that is not JSON throws, as plugins saw before. */
export function readGraphFormat(): unknown {
	try { return JSON.parse(fs.readFileSync(GRAPH_FORMAT_FILE, "utf8")) as unknown; }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

/** WRITE-SIDE STAMP: creates the sidecar on the first graph-family write
 *  (lazy); afterwards a no-op existence-wise. Callers keep their own mkdir. */
export function ensureGraphFormat(): void {
	if (stampedVersion() !== null) return;
	fs.mkdirSync(path.dirname(GRAPH_FORMAT_FILE), { recursive: true });
	writeFileAtomicSync(GRAPH_FORMAT_FILE, JSON.stringify({ version: CURRENT_GRAPH_FORMAT_VERSION }, null, "\t") + "\n", { allowInPlaceFallback: true });
}

/** True from the first sync of this data folder. */
export const isGraphSynced = (): boolean => (stampedVersion() ?? 0) >= SYNCED_GRAPH_FORMAT_VERSION;

/** True when a newer app saved the graph and the folders. This app must not change them. */
export const isGraphNewer = (): boolean => (stampedVersion() ?? 0) > SYNCED_GRAPH_FORMAT_VERSION;

/** Saves that the first sync of this data folder starts. */
export function stampGraphSynced(): void {
	assertGraphFormat();
	if (isGraphSynced()) return;
	fs.mkdirSync(path.dirname(GRAPH_FORMAT_FILE), { recursive: true });
	writeFileAtomicSync(GRAPH_FORMAT_FILE, JSON.stringify({ version: SYNCED_GRAPH_FORMAT_VERSION }, null, "\t") + "\n");
}
