/**
 * The world of the model of ADR 0005 (`docs/adr/0005-sync-model/`), with the
 * REAL functions of `packages/core/src/sync/`. A device has its families in
 * memory. A computer also has files, and it can stop between two of them.
 *
 * A fault turns one rule off, or back to an earlier version of the ADR. It
 * changes the input or the result of the real functions. Thus the tests show
 * that the checks can fail.
 */
import type { LhMessage } from "@orbitutor/core/native-messages";
import { replayLedger, stepKey, type PracticeEvent } from "@orbitutor/core/practice-ledger";
import { emptyTrash, passTrashDay, recordHas, startTrashDays, trashKey, wireDeletes } from "@orbitutor/core/sync/deletes";
import { compareNumbered, correctNumbers, deleteVersion, familyHash, mergeFamily, nameHash, newFamily, recordsOf, renameVersion, restoreVersion, settleFamily } from "@orbitutor/core/sync/lesson";
import { newLedgerLines, newReviewLines, parseLedger, wireLedger } from "@orbitutor/core/sync/practice";
import { parseFamily } from "@orbitutor/core/sync/parse";
import type { DeleteRecord, DeviceKind, Numbered, SyncClock, SyncFamily, SyncVersion, TrashedVersion, WireFamily } from "@orbitutor/core/sync/types";
import { coreIdsOf, isCompaction, isStartOf, comparedOf, wireVersion } from "@orbitutor/core/sync/version";

/** One step of the model's clock. One day is 50 steps. */
export const UNIT = (24 * 60 * 60 * 1000) / 50;
export const DAY = 50;
export const TRASH_DAYS = 30;
const START = Date.UTC(2026, 0, 1);

export interface Faults {
	computerKeepsId?: boolean;
	copyLedger?: boolean;
	machineCounts?: boolean;
	longerWins?: boolean;
	mirrorWrites?: boolean;
	bluntDelete?: boolean;
	noTrash?: boolean;
	noNotice?: boolean;
	markerMessage?: boolean;
	titleById?: boolean;
	numbers?: "limit" | "counter" | "open";
	replaceContent?: boolean;
	replaceRecord?: boolean;
	noJournal?: boolean;
}

interface Files {
	records: Map<string, SyncVersion>;
	sync: { trash: TrashedVersion[]; deletes: DeleteRecord[]; all: SyncVersion[] } | null;
}
export interface Device {
	name: string;
	kind: DeviceKind;
	/** How wrong the clock is, in steps. */
	clock: number;
	lessons: Map<string, SyncFamily>;
	ledger: PracticeEvent[];
	files: Map<string, Files>;
}
export const newDevice = (name: string, kind: DeviceKind): Device => ({ name, kind, clock: 0, lessons: new Map(), ledger: [], files: new Map() });

export class Cut extends Error {}

/** What the world does during a sync. */
export interface Hooks {
	cut: () => void;
	during: () => void;
	busy: () => boolean;
}

export class World {
	readonly faults: Faults;
	time = 1000;
	hooks: Hooks = { cut: () => {}, during: () => {}, busy: () => false };
	/** The failed replies and the marker messages, for the checks. */
	readonly machines = new Set<string>();
	readonly markers = new Set<string>();
	private next = 0;
	constructor(faults: Faults) {
		this.faults = faults;
	}

	now = (d: Device): number => START + (this.time + d.clock) * UNIT;
	clock(d: Device): SyncClock {
		// With the fault "open", a number has no maximum.
		return { now: this.faults.numbers === "open" ? Number.MAX_SAFE_INTEGER : this.now(d), device: d.kind };
	}
	stamp = (step: number): number => START + step * UNIT;
	id = (prefix: string): string => `${prefix}${this.next++}`;

	// ─── Messages and versions ─────────────────────────────────────────────

	say(d: Device, id = this.id("n"), at: number | undefined = this.stamp(++this.time)): LhMessage {
		return { id, role: "user", content: `text ${id}`, ...(at === undefined ? {} : { timestamp: at }), ...(d.kind === "phone" ? { madeOn: "phone" } : {}) } as LhMessage;
	}
	/** A failed reply with no text. With the fault, the rules see it as a real message. */
	failed(d: Device, id = this.id("f")): LhMessage {
		this.machines.add(id);
		const said = this.say(d, id);
		return this.faults.machineCounts ? said : replyOf(said, [], "error");
	}
	/** One concluded problem of a practice session: the calls and their results. */
	practiced(d: Device, stepId: string, outcome: string): LhMessage[] {
		const said = this.say(d);
		const call = (name: string, args: object) => ({ type: "toolCall", id: `${name}-${said.id}`, name, arguments: args });
		const result = (name: string) =>
			({ ...this.say(d, this.id("r"), said.timestamp as number), role: "toolResult", toolCallId: `${name}-${said.id}`, toolName: name, content: [{ type: "text", text: "ok" }], isError: false }) as unknown as LhMessage;
		const calls = replyOf(said, [call("problem", { step: stepId, statement: "p" }), call("conclude", { outcome })], "toolUse");
		return [calls, result("problem"), result("conclude")];
	}
	summary(d: Device): LhMessage {
		return { ...this.say(d, this.id("c")), role: "custom", customType: "compaction", content: `summary of ${d.name}`, display: true, details: {} } as unknown as LhMessage;
	}
	version(d: Device, messages: LhMessage[], practice = false): SyncVersion {
		const at = new Date(this.now(d)).toISOString();
		return {
			messages,
			name: { value: "", change: 0, by: "computer" },
			folder: { value: null, change: 0, by: "computer" },
			createdAt: at,
			updatedAt: at,
			...(practice ? { kind: "practice" as const, practiceSource: { lessonChatId: "lesson", stepIds: ["s0", "s1"] } } : {}),
			turns: [],
			extractions: [],
			sideChats: [],
		};
	}

	// ─── Families ──────────────────────────────────────────────────────────

	family = (d: Device, root: string): SyncFamily => d.lessons.get(root) ?? newFamily(root);

	/** Saves a family. A computer can stop after each file. A phone has a transaction. */
	save(d: Device, family: SyncFamily): void {
		const root = family.id;
		d.lessons.set(root, family);
		this.review(d, family);
		if (d.kind === "phone") return;
		const disk = d.files.get(root) ?? { records: new Map(), sync: null };
		d.files.set(root, disk);
		const records = new Map(recordsOf(family).map((r) => [r.recordId, r.version]));
		// First one file with the complete family, then the lesson files, then the end mark.
		const { trash, deletes } = family;
		disk.sync = { trash, deletes, all: this.faults.noJournal ? [] : family.versions };
		this.hooks.cut();
		for (const [id, version] of records) {
			disk.records.set(id, version);
			this.hooks.cut();
		}
		for (const id of [...disk.records.keys()]) {
			if (records.has(id)) continue;
			disk.records.delete(id);
			this.hooks.cut();
		}
		disk.sync = { ...disk.sync, all: [] };
	}
	private review(d: Device, family: SyncFamily): void {
		const lines = (part: SyncFamily) => newReviewLines(d.ledger, part, { now: this.now(d) + 1000 * DAY * UNIT, device: undefined, familyIdOf: (id) => id });
		if (!this.faults.copyLedger) d.ledger.push(...lines(family));
		else for (const { recordId, version } of recordsOf(family)) d.ledger.push(...lines({ ...family, id: recordId, versions: [version] }));
	}
	/** The start of the desktop app: it knows only the files. */
	restart(d: Device): void {
		if (d.kind === "phone") return;
		d.lessons = new Map();
		for (const [root, { records, sync }] of d.files)
			this.update(d, { ...newFamily(root, [...records.values(), ...(sync?.all ?? [])]), trash: sync?.trash ?? [], deletes: sync?.deletes ?? [] });
	}
	/** After each change on a device, as after a merge. */
	update(d: Device, family: SyncFamily): void {
		this.save(d, this.settled(family, (f) => settleFamily(f, this.clock(d))));
	}

	/** Runs a real function with the faults that change the result of the split. */
	private settled(family: SyncFamily, run: (family: SyncFamily) => SyncFamily, received: readonly SyncVersion[] = []): SyncFamily {
		const { bluntDelete, longerWins, noTrash, noNotice } = this.faults;
		let next = bluntDelete ? run({ ...family, deletes: this.blunt(family, received) }) : run(family);
		if (bluntDelete) {
			const real = new Map(family.deletes.map((r) => [r.id, r.messageIds]));
			const records = next.deletes.map((r) => ({ ...r, messageIds: real.get(r.id) ?? r.messageIds.filter((id) => !id.startsWith("+")) }));
			next = { ...next, deletes: [...new Map(records.map((r) => [r.id, r])).values()] };
		}
		if (longerWins && next.versions.length > 1) {
			const longest = [...next.versions].sort((a, b) => coreIdsOf(b.messages).length - coreIdsOf(a.messages).length || (coreIdsOf(a.messages).join() < coreIdsOf(b.messages).join() ? -1 : 1));
			next = { ...next, versions: longest.slice(0, 1) };
		}
		if (noTrash) next = emptyTrash(next).family;
		if (noNotice) next = acceptNotice(next);
		return next;
	}
	/** The fault: a record covers each version that has one of its messages. */
	private blunt(family: SyncFamily, received: readonly SyncVersion[]): DeleteRecord[] {
		const lists = [...family.versions, ...family.trash.map((e) => e.version), ...received].map((v) => coreIdsOf(v.messages));
		return family.deletes.map((record) => {
			const ids = new Set(record.messageIds);
			return { ...record, messageIds: [...new Set([...record.messageIds, ...lists.filter((list) => list.some((id) => ids.has(id))).flat()])] };
		});
	}

	// ─── What the learner does ─────────────────────────────────────────────

	delete(d: Device, root: string, version: SyncVersion, id: string): void {
		this.save(d, this.settled(this.family(d, root), (f) => deleteVersion(f, version, "delete-nodes", id, this.clock(d))));
	}
	restore(d: Device, root: string, entry: TrashedVersion): void {
		const family = this.family(d, root);
		if (!this.faults.markerMessage) return this.save(d, this.settled(family, (f) => restoreVersion(f, entry.version, this.clock(d))));
		const marker = this.say(d);
		this.markers.add(marker.id);
		const version = { ...entry.version, messages: [...entry.version.messages, marker] };
		this.update(d, { ...family, trash: family.trash.map((e) => (e === entry ? { ...e, version } : e)) });
	}
	rename(d: Device, root: string, version: SyncVersion, text: string): void {
		const { numbers } = this.faults;
		let named = renameVersion(version, text, { now: this.now(d), device: d.kind });
		if (numbers === "counter") named = { ...named, name: { ...named.name, change: version.name.change + 1 } };
		if (numbers === "open") named = { ...named, name: { ...named.name, change: Math.max(version.name.change + 1, this.now(d)) } };
		const family = this.family(d, root);
		this.update(d, { ...family, versions: family.versions.map((v) => (v === version ? named : v)) });
	}
	notice(d: Device): void {
		for (const family of [...d.lessons.values()]) if (family.trash.length > 0) this.save(d, acceptNotice(family));
	}
	/** One day of use. Only days after the notice count. */
	passDay(d: Device): void {
		for (const family of [...d.lessons.values()]) if (family.trash.length > 0) this.save(d, passTrashDay(family).family);
	}

	// ─── One sync ──────────────────────────────────────────────────────────

	/** It gives the number of lessons that travelled. */
	sync(phone: Device, computer: Device): number {
		const { hooks } = this;
		let transfers = 0;
		if (!this.faults.numbers) for (const d of [phone, computer]) this.correct(d);
		for (const root of new Set([...computer.lessons.keys(), ...phone.lessons.keys()])) {
			if (hooks.busy()) continue;
			// Equal hashes: the apps send nothing.
			const [mine, theirs] = [this.family(phone, root), this.family(computer, root)];
			if (familyHash(mine) === familyHash(theirs) && nameHash(mine) === nameHash(theirs)) continue;
			transfers++;
			this.merge(computer, root, this.wire(phone, root), phone, computer);
			hooks.cut();
			hooks.during();
			this.merge(phone, root, this.wire(computer, root), computer, computer);
			hooks.cut();
		}
		phone.ledger.push(...newLedgerLines(phone.ledger, parseLedger(JSON.parse(JSON.stringify(wireLedger(computer.ledger))), Number.MAX_SAFE_INTEGER), computer.name));
		return transfers;
	}
	private correct(d: Device): void {
		for (const family of [...d.lessons.values()]) {
			const next = correctNumbers(family, this.now(d));
			if (next.versions.some((v, i) => v !== family.versions[i])) this.save(d, next);
		}
	}
	/** What the other device reads: JSON with no summary and no Trash, through the parser. */
	wire(d: Device, root: string): WireFamily {
		const family = this.family(d, root);
		const sent: unknown = JSON.parse(JSON.stringify({ versions: family.versions.map((v) => wireVersion(v, d.kind)), deletes: wireDeletes(family) }));
		// An honest device sends no empty family. The parser refuses it.
		return isEmpty(family) ? { versions: [], deletes: [] } : parseFamily(sent, root, d.kind);
	}

	private merge(d: Device, root: string, received: WireFamily, source: Device, computer: Device): void {
		const { faults } = this;
		let mine = d.lessons.get(root) ?? null;
		const before = mine;
		if (mine && faults.replaceRecord) {
			const theirs = new Map(received.deletes.map((r) => [r.id, r.messageIds]));
			mine = { ...mine, deletes: mine.deletes.map((r) => ({ ...r, messageIds: theirs.get(r.id) ?? r.messageIds })) };
		}
		if (mine && faults.replaceContent && d.kind === "phone") mine = withContentOf(received.versions, mine);
		if (faults.numbers === "limit") received = { ...received, versions: received.versions.map((v) => ({ ...v, name: limited(v, before) })) };
		const first = this.family(computer, root).versions[0];
		let next = this.settled(
			mine ?? newFamily(root),
			(family) => mergeFamily(root, mine ? family : null, received, { from: source.kind, carrier: source.name, now: this.clock(d).now }, () => d.lessons.values()).family,
			received.versions,
		);
		if (isEmpty(next)) return;
		if (faults.computerKeepsId && first) {
			const keeps = next.versions.find((v) => isStartOf(comparedOf(first.messages), comparedOf(v.messages)));
			if (keeps) next = { ...next, versions: [keeps, ...next.versions.filter((v) => v !== keeps)] };
		}
		if (faults.titleById) next = { ...next, versions: namesById(root, next.versions, before?.versions ?? [], received.versions) };
		this.save(d, next);
	}
}

const isEmpty = ({ versions, trash, deletes }: SyncFamily): boolean => versions.length + trash.length + deletes.length === 0;
/** The learner selects "OK" for all versions in the Trash. */
export const acceptNotice = (family: SyncFamily): SyncFamily => startTrashDays(family, new Set(family.trash.map((entry) => trashKey(entry.version))));

/** A reply of the teacher, with all fields that the app saves. */
export function replyOf(said: LhMessage, content: unknown[], stopReason: string): LhMessage {
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
	const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost };
	const failure = stopReason === "error" ? { errorMessage: "The provider did not answer." } : {};
	return { ...said, role: "assistant", content, stopReason, api: "test", provider: "test", model: "test", usage, ...failure } as unknown as LhMessage;
}

/** The rule of 777788fd: the phone takes the content of the computer. */
function withContentOf(versions: readonly SyncVersion[], family: SyncFamily): SyncFamily {
	const content = new Map(versions.flatMap((v) => v.messages.map((m) => [m.id, m] as const)));
	const replaced = (v: SyncVersion): SyncVersion => ({ ...v, messages: v.messages.map((m) => content.get(m.id) ?? m) });
	return { ...family, versions: family.versions.map(replaced), trash: family.trash.map((e) => (e.daysLeft === null ? { ...e, version: replaced(e.version) } : e)) };
}
/** The rule of 8aa9910f: a number can be only a little higher. The ADR had 1000, the model has 3. */
function limited(version: SyncVersion, mine: SyncFamily | null): Numbered<string> {
	const last = mine?.versions.find((v) => v.messages[0]?.id === version.messages[0]?.id)?.name.change ?? 0;
	return version.name.change > last + 3 ? { value: "", change: 0, by: "computer" } : version.name;
}
/** The rule of 8aa9910f: a name belongs to a record id, not to a version. */
function namesById(root: string, next: readonly SyncVersion[], ...known: (readonly SyncVersion[])[]): SyncVersion[] {
	const names = new Map<string, Numbered<string>>();
	for (const versions of known)
		for (const { recordId, version } of recordsOf({ id: root, versions: [...versions] })) {
			const name = names.get(recordId);
			if (!name || compareNumbered(version.name, name) > 0) names.set(recordId, version.name);
		}
	return recordsOf({ id: root, versions: [...next] }).map(({ recordId, version }) => ({ ...version, name: names.get(recordId) ?? { value: "", change: 0, by: "computer" } }));
}

// ─── The checks ──────────────────────────────────────────────────────────────

/** The messages without the failed replies at the end. The faults do not change it. */
export function realMessages(world: World, messages: readonly LhMessage[]): LhMessage[] {
	const list = messages.filter((m) => !isCompaction(m));
	while (list.length > 0 && world.machines.has(list.at(-1)!.id)) list.pop();
	return list;
}
/** All messages with their text that a device has, in a lesson or in the Trash. */
export function messagesOf(world: World, d: Device): Set<string> {
	const out = new Set<string>();
	for (const family of d.lessons.values())
		for (const v of [...family.versions, ...family.trash.map((e) => e.version)]) {
			for (const m of realMessages(world, v.messages)) out.add(`${m.id} ${JSON.stringify((m as { content: unknown }).content)}`);
			for (const m of v.messages) if (isCompaction(m)) out.add(`summary ${m.id}`);
			for (const t of v.sideChats) for (const m of t.messages) out.add(`side ${t.id} ${m.id}`);
			for (const t of v.turns) out.add(`turn ${t.id}`);
		}
	return out;
}
export const hasRecord = (record: { messageIds: readonly string[] }, messages: readonly LhMessage[]): boolean =>
	recordHas({ id: "", family: "", mode: "delete-nodes", cancelled: false, messageIds: [...record.messageIds] }, messages.map((m) => m.id));

/** What the due list of a device counts: the reviews of each step. */
export const results = (d: Device): string => JSON.stringify([...replayLedger(d.ledger)].sort(([a], [b]) => (a < b ? -1 : 1)));
export const reviewsOf = (d: Device, stepId: string): number => replayLedger(d.ledger).get(stepKey("lesson", stepId))?.sessions ?? 0;
