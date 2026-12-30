/**
 * The slow work for what all lessons share: the knowledge graph, the folders
 * and the practice ledger (ADR 0005, section 6). It runs in the worker of
 * `work.ts`. It changes no file of the learner. New files go to a folder of their own.
 */
import * as fs from "node:fs";
import type { Position } from "@orbitutor/core/contracts";
import { deriveView, getGraph } from "@orbitutor/core/graph";
import { settleGraphLayout } from "@orbitutor/core/layout-settle";
import { graphHash, ledgerHash, organizationHash, parseOrganization, placesLeftOut, SyncRefusal, wireLedger, wireOrganization, type RefusalCode, type SkippedLine, type SyncOrganization } from "@orbitutor/core/sync/index";
import { isGraphNewer } from "../../store/graph-format.ts";
import { graphStore } from "../../store/graph.ts";
import { prepareGraph, readSyncedGraph, wireOf, type GraphProblem, type PreparedGraph } from "../../store/graph-sync.ts";
import { practiceReviewStore } from "../../store/practice-reviews.ts";
import { prepareOrganization, readSyncedOrganization, type PreparedOrganization } from "../../store/source-organization.ts";
import { SERVICE_LIMITS } from "./limits.ts";
import { parseJsonBody } from "./scan.ts";

export type SharedProblem = GraphProblem;
type Problem = { state: SharedProblem };
type Refused = { state: "refused"; reason: RefusalCode };
type Body = { state: "ok"; body: Uint8Array } | { state: "too-large" } | Problem;
export interface SharedInput {
	body: Uint8Array;
	/** The id of the phone. It comes from the token, never from the body. */
	carrier: string;
	now: number;
	/** For the ready files. The server removes it, also after a stop of the worker. */
	folder: string;
}

const jsonBytes = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));
function bodyFrom(value: unknown): Body {
	const body = jsonBytes(value);
	return body.length < SERVICE_LIMITS.bodyBytes ? { state: "ok", body } : { state: "too-large" };
}
/** A body that the parser refuses is an answer and no error. */
function refusing<T>(work: () => T): T | Refused {
	try {
		return work();
	} catch (error) {
		if (error instanceof SyncRefusal) return { state: "refused", reason: error.code };
		throw error;
	}
}

// ─── The graph ───────────────────────────────────────────────────────────────

/** Many lines can wait for many records each. The phone needs one of them for a new try, so a long list gets shorter. */
export function shortSkipped(skipped: SkippedLine[], limit = SERVICE_LIMITS.bodyBytes - 1_000): SkippedLine[] {
	let out = skipped;
	for (const most of [100, 10, 1]) {
		if (jsonBytes(out).length < limit) break;
		out = skipped.map((line) => (line.needs && line.needs.length > most ? { ...line, needs: line.needs.slice(0, most) } : line));
	}
	return out;
}

export function mergeGraph({ body, carrier, now, folder }: SharedInput): PreparedGraph | Refused {
	return refusing(() => {
		const raw = parseJsonBody(body);
		fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
		const prepared = prepareGraph(raw, { carrier, now }, folder);
		return prepared.state === "ready" ? { ...prepared, answer: { ...prepared.answer, skipped: shortSkipped(prepared.answer.skipped) } } : prepared;
	});
}
/** The hash of all lines that travel. `cut`: the lines of other devices that have no place in the body. */
export interface GraphState {
	hash: string;
	cut: number;
}
export function hashGraph(): Problem | ({ state: "ok" } & GraphState) {
	const graph = readSyncedGraph();
	if (typeof graph === "string") return { state: graph };
	const wire = wireOf(graph);
	return { state: "ok", hash: graphHash(wire), cut: wire.cut ?? 0 };
}
export function readGraph(): Body {
	const graph = readSyncedGraph();
	return typeof graph === "string" ? { state: graph } : bodyFrom(wireOf(graph));
}
/** Is there an idea or an argument with no place on the map? */
export function lacksPlaces(): boolean {
	const places = graphStore.readPositions();
	return deriveView(getGraph(graphStore)).nodes.some((node) => !Object.hasOwn(places, node.id));
}
/** The places of the ideas on the map, also of the new ones. The server saves them. `isQuick`: each new idea gets its start place near its neighbors, with no calculation. */
export function placeIdeas({ isQuick }: { isQuick: boolean }): Record<string, Position> | null {
	let places: Record<string, Position> | null = null;
	settleGraphLayout({ ...graphStore, writePositions: (next) => void (places = next) }, isQuick ? { ticks: 0 } : {});
	return places;
}

// ─── The folders ─────────────────────────────────────────────────────────────

function readingFolders<T>(work: () => T): T | Problem {
	try {
		return work();
	} catch (error) {
		if (error instanceof SyncRefusal) throw error;
		console.error("[sync] the folders cannot be read. The app does not change them:", error);
		return { state: isGraphNewer() ? "newer" : "unreadable" };
	}
}

/** What a phone gets. One item with a form that the other app refuses must not stop the others. */
function folderBody(): { wire: SyncOrganization; left: number } {
	const own = readSyncedOrganization();
	const isGood = (item: Partial<SyncOrganization>) => {
		try {
			parseOrganization({ folders: [], placements: [], ...item });
			return true;
		} catch {
			return false;
		}
	};
	const wire = wireOrganization(own);
	const good = { folders: wire.folders.filter((folder) => isGood({ folders: [folder] })), placements: wire.placements.filter((place) => isGood({ placements: [place] })) };
	return { wire: good, left: placesLeftOut(own) + wire.folders.length - good.folders.length + wire.placements.length - good.placements.length };
}

export function mergeFolders({ body, carrier, now, folder }: SharedInput): ({ state: "ready" } & PreparedOrganization) | Problem | Refused {
	return refusing(() => {
		const received = parseOrganization(parseJsonBody(body));
		fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
		return readingFolders(() => ({ state: "ready" as const, ...prepareOrganization(received, { carrier, now }, folder) }));
	});
}
export interface FoldersState {
	hash: string;
	/** The folders and the places that have no place in the body. */
	placesLeftOut: number;
}
export const hashFolders = (): Problem | ({ state: "ok" } & FoldersState) =>
	readingFolders(() => {
		const { wire, left } = folderBody();
		return { state: "ok" as const, hash: organizationHash(wire), placesLeftOut: left };
	});
export const readFolders = (): Body => readingFolders(() => bodyFrom(folderBody().wire));

// ─── The practice ledger ─────────────────────────────────────────────────────

/** Only `wireLedger` makes the lines that leave: it removes the ids of the phones. */
function ledgerLines(): ReturnType<typeof wireLedger> | Problem {
	try {
		return wireLedger(practiceReviewStore.readEvents());
	} catch (error) {
		console.error("[sync] the practice ledger cannot be read:", error);
		return { state: "unreadable" };
	}
}
export function hashLedger(): Problem | { state: "ok"; hash: string } {
	const lines = ledgerLines();
	return "state" in lines ? lines : { state: "ok", hash: ledgerHash(lines) };
}
export function readLedger(): Body {
	const lines = ledgerLines();
	return "state" in lines ? lines : bodyFrom(lines);
}
