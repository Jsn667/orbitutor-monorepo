/**
 * The parser of the sync (ADR 0005, section 9). Each record from another device
 * goes through it, on the computer and on the phone, before the hash and the
 * merge. It treats each input as hostile: a paired phone can be stolen.
 *
 * `parseFamily` throws a `SyncRefusal`, and the lesson stays on its own device.
 * `parseGraph` only skips a bad line. A route checks the bytes, the rate and the
 * depth of a body before `JSON.parse`.
 */
import type { SourceFolder } from "../source-organization.ts";
import { parsePracticeSource } from "../practice-source.ts";
import { cleanStoredErrors } from "../saved-errors.ts";
import { checkJson, fields, flag, idForm, isObject, json, list, number, object, oneOf, refuse, shortText, text, timeText, time, type Check, type Json } from "./checks.ts";
import { lineHash, type LineKind, type RemovalList, type SkippedLine, type WireGraph, type WireNote } from "./graph.ts";
import { copyJson } from "./hash.ts";
import { isArgumentId, isFolderId, isIdeaId, isImageId, isMessageId, isNoteId } from "./ids.ts";
import { SYNC_LIMITS } from "./limits.ts";
import type { SyncFolder, SyncOrganization, SyncPlacement } from "./organization.ts";
import { checkMessage } from "./parse-message.ts";
import type { DeviceKind, Numbered, SyncVersion, WireDelete, WireFamily } from "./types.ts";
import { planFrom } from "./version.ts";

const own = (raw: Json, name: string): unknown => (Object.hasOwn(raw, name) ? raw[name] : undefined);
const messageId = idForm(isMessageId);
const name = shortText(512);
const title = shortText(SYNC_LIMITS.nameChars);

/** A wrong number refuses only the number. It counts as 0, so each other value wins. */
function numbered<T>(raw: unknown, value: (raw: unknown) => T): Numbered<T> {
	if (!isObject(raw)) refuse("shape");
	const change = own(raw, "change");
	return {
		value: value(own(raw, "value")),
		change: Number.isSafeInteger(change) && (change as number) >= 0 ? (change as number) : 0,
		by: own(raw, "by") === "computer" ? "computer" : "phone",
	};
}
const checked =
	<T>(check: Check) =>
	(raw: unknown): T => {
		check(raw);
		return raw as T;
	};
const folderId: Check = (value) => (value === null ? undefined : idForm(isFolderId)(value));

function noDoubles(ids: readonly unknown[]): void {
	if (new Set(ids).size !== ids.length) refuse("double-id");
}

// ─── Lessons ─────────────────────────────────────────────────────────────────

const sideMessage = fields({
	id: messageId,
	role: oneOf("user", "assistant"),
	text,
	at: timeText,
	"quotes?": list(text),
	"quoteCitations?": list(text),
	"model?": name,
	"requestId?": name,
	"stopped?": flag,
	"pending?": flag,
	"error?": text,
});
const sideChat = fields({
	id: messageId,
	anchor: fields({ messageId, partId: name, blockIndex: number, blockText: text }),
	open: flag,
	createdAt: timeText,
	messages: list(sideMessage, SYNC_LIMITS.messages),
	"contextSnapshot?": list(sideMessage, SYNC_LIMITS.messages),
});
/** Providers do not report each number. JSON has no field for `undefined`. */
const count: Check = (value) => (value === null ? undefined : number(value));
const step = fields({ "inputTokens?": count, "outputTokens?": count, "cacheReadTokens?": count, "cacheWriteTokens?": count, "cacheWrite1hTokens?": count, "reasoningTokens?": count });
const turn = fields({ id: name, messageId, at: timeText, model: name, steps: list(step) });
const extraction = fields({ startedAt: time, at: timeText, durationMs: number, "stats?": object, stages: object });
const snapshot = fields({ mimeType: oneOf("image/png", "image/jpeg"), data: oneOf(""), width: number, height: number });

function parseSideChats(raw: unknown): SyncVersion["sideChats"] {
	try {
		list(sideChat, SYNC_LIMITS.sideChats)(raw);
	} catch {
		refuse("side-chat");
	}
	const threads = raw as SyncVersion["sideChats"];
	noDoubles(threads.map((thread) => thread.id));
	for (const thread of threads) noDoubles(thread.messages.map((message) => message.id));
	return threads;
}

function parseMessages(raw: unknown): SyncVersion["messages"] {
	if (!Array.isArray(raw)) refuse("shape");
	if (raw.length > SYNC_LIMITS.messages) refuse("too-many");
	// A summary never syncs. An older device can send one, and it must not replace the own summary.
	const messages = raw.filter((message) => !isObject(message) || message.role !== "custom" || message.customType !== "compaction");
	for (const message of messages) checkMessage(message);
	noDoubles(messages.map((message) => message.id));
	return messages;
}

function parseSnapshots(raw: unknown): NonNullable<SyncVersion["imageSnapshots"]> {
	if (!isObject(raw)) refuse("shape");
	const entries = Object.entries(raw);
	if (entries.length > SYNC_LIMITS.messages) refuse("too-many");
	for (const [id, image] of entries) {
		if (!isImageId(id)) refuse("id");
		snapshot(image);
	}
	return Object.fromEntries(entries) as NonNullable<SyncVersion["imageSnapshots"]>;
}

const optional = <T>(value: unknown, parse: (value: unknown) => T, other: T): T => (value === undefined ? other : parse(value));

/**
 * One version. Unknown fields of the lesson go away, also `conflictOf` and each
 * record id: this device calculates them itself. An unknown field in a message
 * refuses the lesson.
 */
export function parseVersion(input: unknown, from: DeviceKind): SyncVersion {
	if (!isObject(input)) refuse("shape");
	checkJson(input);
	const raw = cleanStoredErrors(copyJson(input) as Json);
	const kind = own(raw, "kind");
	if (kind !== undefined) oneOf("teach", "practice")(kind);
	const source = own(raw, "practiceSource");
	const practiceSource = source === undefined ? undefined : (parsePracticeSource(source) ?? refuse("shape"));
	if (practiceSource && !isMessageId(practiceSource.lessonChatId)) refuse("id");
	const snapshots = own(raw, "imageSnapshots");
	const plan = own(raw, "tree");
	// The computer makes the plan again from the messages. It never takes one from a phone.
	const tree = from === "phone" || plan === undefined ? null : (planFrom(plan) ?? refuse("shape"));
	const turns = optional(own(raw, "turns"), checked<SyncVersion["turns"]>(list(turn)), []);
	const extractions = optional(own(raw, "extractions"), checked<SyncVersion["extractions"]>(list(extraction)), []);
	noDoubles(turns.map((item) => item.id));
	noDoubles(extractions.map((item) => item.startedAt));
	return {
		messages: parseMessages(own(raw, "messages")),
		name: numbered(own(raw, "name"), checked<string>(title)),
		folder: numbered(own(raw, "folder"), checked<string | null>(folderId)),
		createdAt: checked<string>(timeText)(own(raw, "createdAt")),
		updatedAt: checked<string>(timeText)(own(raw, "updatedAt")),
		...(kind === "practice" ? { kind } : {}),
		...(practiceSource ? { practiceSource } : {}),
		...(tree ? { tree } : {}),
		...(snapshots === undefined ? {} : { imageSnapshots: parseSnapshots(snapshots) }),
		turns,
		extractions,
		sideChats: optional(own(raw, "sideChats"), parseSideChats, []),
	};
}

const deleteRecord = fields({
	id: messageId,
	family: messageId,
	messageIds: list(messageId, SYNC_LIMITS.messages),
	mode: oneOf("preserve-graph", "delete-nodes"),
	cancelled: flag,
});
/** The delete records of a family. */
export function parseDeletes(raw: unknown, family: string): WireDelete[] {
	list(deleteRecord, SYNC_LIMITS.deletes)(raw);
	const records = raw as WireDelete[];
	noDoubles(records.map((record) => record.id));
	if (records.some((record) => record.family !== family)) refuse("id");
	return copyJson(records);
}

/** The body of a lesson request. The route checks the family id with `acceptsFamilyId`. */
export function parseFamily(raw: unknown, family: string, from: DeviceKind): WireFamily {
	if (!isObject(raw)) refuse("shape");
	const versions = own(raw, "versions");
	if (!Array.isArray(versions)) refuse("shape");
	if (versions.length > SYNC_LIMITS.versions) refuse("too-many");
	return { versions: versions.map((version) => parseVersion(version, from)), deletes: parseDeletes(own(raw, "deletes"), family) };
}

// ─── The graph ───────────────────────────────────────────────────────────────

const graphText = shortText(SYNC_LIMITS.graphTextChars);
const point = fields({
	chatId: messageId,
	messageId: (value) => (value === "" ? undefined : messageId(value)),
});
const provenance = list(point);
const LINES: Record<LineKind | "notes", Check> = {
	nodes: fields({ id: idForm(isIdeaId), name: graphText, statement: graphText, aliases: list(graphText), createdAt: timeText, provenance }),
	chains: (value) => {
		fields({ id: idForm(isArgumentId), premises: list(idForm(isIdeaId), SYNC_LIMITS.premises), conclusion: idForm(isIdeaId), createdAt: timeText, provenance })(value);
		if ((value as { premises: unknown[] }).premises.length === 0) refuse("shape");
	},
	coverage: fields({ chatId: messageId, fp: idForm(isImageId), tokens: number, foldedAt: timeText }),
	checkpoints: fields({ chatId: messageId, foldedAt: timeText }),
	notes: (value) => {
		fields({ id: idForm(isNoteId), filePath: title, importedAt: timeText })(value);
		if (/[\\/]/.test((value as WireNote).filePath)) refuse("shape");
	},
};
const removals = fields({
	ids: list(idForm((id) => isIdeaId(id) || isArgumentId(id)), SYNC_LIMITS.graphLines),
	notes: list(fields({ id: idForm(isNoteId), importedAt: timeText }), SYNC_LIMITS.graphLines),
});

/** The graph of the other device. A bad line goes to `skipped`, and the others stay. */
export function parseGraph(raw: unknown, from: DeviceKind): { graph: WireGraph; skipped: SkippedLine[] } {
	if (!isObject(raw)) refuse("shape");
	checkJson(raw);
	const skipped: SkippedLine[] = [];
	let lines = 0;
	const good = <T>(kind: LineKind | "notes"): T[] => {
		const all = optional(own(raw, kind), checked<unknown[]>(list(json)), []);
		lines += all.length;
		if (lines > SYNC_LIMITS.graphLines) refuse("too-many");
		return all.filter((line) => {
			try {
				LINES[kind](line);
				return true;
			} catch {
				skipped.push({ hash: lineHash(kind, isObject(line) ? line : { line }) });
				return false;
			}
		}) as T[];
	};
	const graph: WireGraph = { nodes: good("nodes"), chains: good("chains"), coverage: good("coverage"), checkpoints: good("checkpoints"), notes: good("notes"), removed: { ids: [], notes: [] } };
	// The computer never takes a removal list from a phone.
	if (from === "computer") graph.removed = optional(own(raw, "removed"), checked<RemovalList>(removals), graph.removed);
	return { graph, skipped };
}

// ─── The folders ─────────────────────────────────────────────────────────────

const folderName: Check = (value) => {
	title(value);
	if ((value as string).trim() === "") refuse("shape");
};
const folderState = fields({ name: folderName, parentId: folderId, deleted: flag });
const placement = fields({ folderId, "name?": folderName });

export function parseOrganization(raw: unknown): SyncOrganization {
	if (!isObject(raw)) refuse("shape");
	checkJson(raw);
	const items = (field: string, max: number, form: (id: unknown) => boolean): Json[] => {
		const all = own(raw, field);
		list(object, max)(all);
		for (const item of all as Json[]) idForm(form)(own(item, "id"));
		noDoubles((all as Json[]).map((item) => item.id));
		return all as Json[];
	};
	return {
		// Deleted folders stay in the list, so it can be longer than the limit for folders.
		folders: items("folders", 2 * SYNC_LIMITS.folders, isFolderId).map((item): SyncFolder => ({
			id: item.id as string,
			createdAt: checked<SourceFolder["createdAt"]>(timeText)(own(item, "createdAt")),
			...numbered(item, checked<SyncFolder["value"]>(folderState)),
		})),
		placements: items("placements", SYNC_LIMITS.graphLines, isNoteId).map((item): SyncPlacement => ({ id: item.id as string, ...numbered(item, checked<SyncPlacement["value"]>(placement)) })),
	};
}
