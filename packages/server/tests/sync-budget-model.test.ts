/**
 * The property test of the limits (ADR 0005, section 9, `budget.ts`): two
 * computers, two phones, and hostile devices with a mix of all record kinds,
 * marks and sizes. The lists are very small, so each run is over a limit. The
 * test uses the real parser and merge functions, but it measures on its own.
 * The time moves in each run, and one device has a wrong clock until the end.
 *
 * After each step, these are true on each device:
 * (a) What it sends passes the parser of another device, and each list is in its
 *     limits: the count, the bytes and the JSON values.
 * (b) The items of the learner are here with their mark, and they travel first.
 * (c) No device has more than its share, in count, bytes and values.
 * (d) An update of a known item passed.
 * (f) What a request adds is in the limits as the device saves it, and the parser
 *     does not change a saved record.
 * (g) A request removes no idea, argument or note from the files. An idea that the
 *     learner kept stays visible. Each other idea hides only with a notice, and it
 *     leaves the files only after the learner saw that notice or emptied the Trash.
 * At the end:
 * (e) The transfers end. The items of the learner are on each partner. When two
 *     devices are different, a limit is the reason, and the app can show it.
 *
 * A long run: `npm run test:sync -w @orbitutor/server`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GraphChain, GraphNode, NotesSource } from "@orbitutor/core/contracts/graph";
import { asOwn, isOwn, type Mark, type Marked } from "@orbitutor/core/sync/budget";
import { deleteKey, emptyTrash, isDeleted, passTrashDay, recordHas, startTrashDays, trashKey, wireDeletes, type LeftTrash } from "@orbitutor/core/sync/deletes";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { graphHash, lineHash, wireGraph, type Carried, type GraphLines } from "@orbitutor/core/sync/graph-lines";
import { receiveGraph } from "@orbitutor/core/sync/graph-merge";
import { graphStateAfter, graphToSend, mustGetGraph, type GraphSyncState } from "@orbitutor/core/sync/graph-transfer";
import { eraseAfterTrash, graphView, hiddenEvidence } from "@orbitutor/core/sync/graph-view";
import { continueVersion, correctNumbers, deleteVersion, familyHash, leftOut, mergeFamily, nameHash, newFamily, nextChange, renameVersion, restoreVersion } from "@orbitutor/core/sync/lesson";
import { BUDGETS } from "@orbitutor/core/sync/limits";
import { emptyOrganization, mergeOrganization, organizationHash, placesLeftOut, wireOrganization, type SyncFolder, type SyncOrganization } from "@orbitutor/core/sync/organization";
import { wireMessage } from "@orbitutor/core/sync/message";
import { parseFamily, parseGraph, parseOrganization, parseVersion } from "@orbitutor/core/sync/parse";
import { mustSync, settledHashes, type SettledHashes } from "@orbitutor/core/sync/settled";
import type { DeviceKind, SyncFamily, SyncVersion, WireDelete } from "@orbitutor/core/sync/types";
import { coreIdsOf, unionThreads, versionsToSend, wireVersion } from "@orbitutor/core/sync/version";
import { random } from "./helpers/sync-random.ts";
import { clock, custom, DAY_MS, extraction, failed, iso, NOW, result, sent, thread, turn, user, version } from "./helpers/sync-records.ts";

const RUNS = Math.min(Number(process.env.SYNC_RUNS ?? 40), 1000);
const FIRST_SEED = Number(process.env.SYNC_SEED ?? 0);
const L = "chat_mv27rrra_feff23b6";

/** Small limits for each list. The learner alone never fills them. */
const SMALL = {
	versions: { items: 20 },
	lesson: { items: 9, bytes: 2600, values: 80 },
	deletes: { items: 20, bytes: 5000, values: 200 },
	strangeDeletes: { items: 20, values: 200 },
	sideChats: { items: 20, bytes: 8000, values: 400 },
	sideMessages: { items: 20, bytes: 3000, values: 300 },
	usage: { items: 20, bytes: 3000, values: 300 },
	pictures: { items: 20 },
	otherTexts: { items: 20, bytes: 5000 },
	folders: { items: 20 },
	places: { items: 20 },
	graph: { items: 40, bytes: 14_000, values: 800 },
};
type Name = keyof typeof SMALL;
const real = { ...BUDGETS };
const setLimits = (small: boolean): void => void Object.assign(BUDGETS, real, small ? SMALL : {});

const countValues = (value: unknown): number => (typeof value === "object" && value !== null ? Object.values(value).reduce<number>((sum, item) => sum + countValues(item), 1) : 1);
/** Null, or the limit that the items break. `lists` is the number of full lists that are allowed. */
function overLimit(items: readonly object[], name: Name, lists = 1): string | null {
	const { items: count, bytes, values } = BUDGETS[name] as { items: number; bytes?: number; values?: number };
	const size = { items: items.length, bytes: Buffer.byteLength(JSON.stringify(items)), values: items.reduce((sum, item) => sum + countValues(item), 0) };
	if (size.items > count * lists) return `${name}: ${size.items} items`;
	if (bytes !== undefined && size.bytes > bytes * lists) return `${name}: ${size.bytes} bytes`;
	return values !== undefined && size.values > values * lists ? `${name}: ${size.values} values` : null;
}

interface Device {
	name: string;
	kind: DeviceKind;
	family: SyncFamily;
	folders: SyncOrganization;
	lines: GraphLines;
	notes: Carried<NotesSource>[];
	/** How far the clock of this device is wrong. */
	offset: number;
	/** The messages whose ideas the learner agreed to lose: with a delete, or with "OK" on a notice. */
	agreed: Set<string>;
	/** Another device cancelled a "keep" of the learner when no version here had the message. This delete then does not hide its ideas. */
	spared: Set<string>;
	settled: Map<string, SettledHashes>;
	states: Map<string, GraphSyncState>;
	/** Lessons that this device never had. */
	strange: Map<string, SyncFamily>;
	/** What stayed out in the last transfer with each computer. */
	full: Map<string, number>;
}
const newDevice = (name: string, kind: DeviceKind, base: SyncVersion): Device => ({ name, kind, family: newFamily(L, [base]), folders: emptyOrganization(), lines: { nodes: [], chains: [], coverage: [], checkpoints: [] }, notes: [], offset: 0, agreed: new Set(), spared: new Set(), settled: new Map(), states: new Map(), strange: new Map(), full: new Map() });
const allVersions = (family: SyncFamily): SyncVersion[] => [...family.versions, ...family.trash.map((entry) => entry.version)];
const hex = (n: number) => n.toString(16).padStart(12, "0");
const folder = (n: number, change: number, name = "x"): SyncFolder => ({ id: `folder_00000000-0000-0000-0000-${hex(n)}`, createdAt: iso(1), value: { name, parentId: null, deleted: false }, change, by: "computer" });
const node = (n: number, aliases: string[] = [], messageId = ""): GraphNode => ({ id: `n_${hex(n)}`, name: "n", statement: "s", aliases, createdAt: iso(1), provenance: [{ chatId: L, messageId }] });
const argument = (n: number, premise: string, conclusion: string, messageId = ""): GraphChain => ({ id: `arg_${hex(n)}`, premises: [premise], conclusion, createdAt: iso(1), provenance: [{ chatId: L, messageId }] });
const note = (n: number, at: number): NotesSource => ({ id: `src_${hex(n)}`, filePath: "a.md", importedAt: iso(at) }) as NotesSource;

const familyOf = (d: Device) => (id: string) => (id === L ? d.family : d.strange.get(id));
/** The ideas that the app shows. */
const visible = (d: Device, lines: GraphLines = d.lines) => new Set(graphView(lines, familyOf(d)).nodes.map((line) => line.id));
/** True when an idea with evidence only from this message is hidden. */
const hides = (d: Device, messageId: string) => visible(d, { nodes: [node(1, [], messageId)], chains: [], coverage: [], checkpoints: [] }).size === 0;
/** True when a line with no message id is hidden, with all lines of this device. */
const hidesRest = (d: Device): boolean => hiddenEvidence(d.lines, familyOf(d))({ chatId: L, messageId: "" });
const evidenceOf = (d: Device, id: string) => d.lines.nodes.filter((line) => line.id === id).flatMap((line) => line.provenance.map((point) => point.messageId));
const inFiles = (d: Device) => new Set([...d.lines.nodes.map((line) => lineHash("nodes", line)), ...d.lines.chains.map((line) => lineHash("chains", line)), ...d.notes.map((item) => item.id)]);
/** The records of the learner that delete ideas, with the messages of each one. */
const ownDeletes = ({ family }: Device) => family.deletes.filter((record) => isOwn(record) && !record.cancelled && record.mode === "delete-nodes");
/** The learner deleted the lesson of this message on this device and kept its ideas. This choice wins over each other one. */
const isKept = ({ family }: Device, messageId: string) => {
	return family.deletes.some((record) => isOwn(record) && !record.cancelled && record.mode === "preserve-graph" && (messageId === "" || record.messageIds.includes(messageId)));
};

const familyHashes = (d: Device) => `${familyHash(d.family)} ${nameHash(d.family)}`;
const familyBody = (d: Device) => ({ versions: versionsToSend(d.family).map((v) => wireVersion(v, d.kind)), deletes: wireDeletes(d.family) });

const leftOutOf = (d: Device): number => leftOut(d.family).tooLarge + leftOut(d.family).tooMany;

/** Clearly in the limits of one lesson. */
const isSmall = ({ messages }: SyncVersion): boolean => overLimit(messages.map((m) => wireMessage(m)), "lesson", 0.8) === null;

/** (a) What the device sends is in the limits, and it passes the parser of another device. */
function badBody(d: Device): string | null {
	const { versions, deletes } = familyBody(d);
	parseFamily(sent({ versions, deletes }), L, d.kind);
	const folders = wireOrganization(d.folders);
	parseOrganization(sent(folders));
	const graph = wireGraph(d.lines, d.notes);
	const { skipped } = parseGraph(sent(graph), d.kind);
	if (skipped.length > 0) return "the graph has a line that the parser skips";
	return (
		[
			overLimit(versions, "versions"),
			overLimit(deletes, "deletes"),
			overLimit(folders.folders, "folders"),
			overLimit(folders.placements, "places"),
			overLimit([...graph.nodes, ...graph.chains, ...graph.notes], "graph"),
			...versions.flatMap((v) => [
				overLimit(v.messages, "lesson"),
				overLimit(v.turns, "usage"),
				overLimit(v.extractions, "usage"),
				overLimit(v.sideChats.map((chat) => ({ ...chat, messages: [] })), "sideChats"),
				overLimit(v.sideChats.flatMap((chat) => chat.messages), "sideMessages"),
				overLimit(Object.values(v.imageSnapshots ?? {}), "pictures"),
			]),
		].find((problem) => problem !== null) ?? null
	);
}

/** (c) The items that each device sent, and the ones that it passed on, are at most two full lists. */
function badShare(d: Device): string | null {
	const versions = allVersions(d.family);
	for (const v of versions) {
		const saved = sent(v.messages.map((m) => ({ ...m, received: undefined })));
		if (JSON.stringify(saved) !== JSON.stringify(v.messages.map((m) => wireMessage(m)))) return "a saved message is not the message that the size check measured";
		const problem = isOwn(v) ? null : overLimit(saved, "lesson");
		if (problem) return `a saved lesson is too large: ${problem}`;
	}
	const unique = <T>(pairs: (readonly [string, T])[]): T[] => [...new Map([...pairs].reverse()).values()];
	const chats = [...unionThreads(versions).values()];
	const lists: [Name, readonly Mark[], number][] = [
		["versions", versions, 2],
		// A record with an effect has two more lists.
		["deletes", d.family.deletes, 4],
		["strangeDeletes", [...d.strange.values()].flatMap((family) => family.deletes), 2],
		["usage", unique(versions.flatMap((v) => v.turns.map((t) => [t.id, t] as const))), 2],
		["usage", unique(versions.flatMap((v) => v.extractions.map((e) => [String(e.startedAt), e] as const))), 2],
		["sideChats", chats.map((chat) => ({ ...chat, messages: [] })), 2],
		["sideMessages", chats.flatMap((chat) => chat.messages), 2],
		["pictures", unique(versions.flatMap((v) => Object.entries(v.imageSnapshots ?? {}))), 2],
		["otherTexts", d.family.otherTexts, 2],
		["folders", d.folders.folders, 2],
		["places", d.folders.placements, 2],
		["graph", [...d.lines.nodes, ...d.lines.chains, ...d.notes.map((item) => ({ ...item, filePath: "a.md" }))], 2],
	];
	for (const [name, items, count] of lists) {
		const groups = new Map<string, object[]>();
		for (const item of items) if (!isOwn(item)) groups.set(`${item.carrier} ${item.relayed}`, [...(groups.get(`${item.carrier} ${item.relayed}`) ?? []), wireOf(item)]);
		for (const [group, list] of groups) {
			const problem = overLimit(list, name, count);
			if (problem) return `${group} has too much: ${problem}`;
		}
	}
	return null;
}
/** Without the fields that only this device has. */
const wireOf = (item: object): object => ({ ...item, carrier: undefined, heldIds: undefined, applied: undefined, keepsRest: undefined });

/** Counts what stayed out or had no place, so a run knows when it was over a limit. */
class World {
	over = 0;
	time = NOW;
	/** The first problem of rule (g). */
	wrong: string | null = null;
	now(d: Device): number {
		return this.time + d.offset;
	}
	takeFamily(to: Device, body: unknown, carrier: string, from: DeviceKind): boolean {
		const received = parseFamily(sent(body), L, from);
		assert.deepEqual(parseFamily(sent(received), L, from), received);
		const before = visible(to);
		const held = to.family.deletes.filter((record) => !record.cancelled && record.mode === "delete-nodes" && record.heldIds.length > 0);
		const kept = to.family.deletes.filter((record) => isOwn(record) && !record.cancelled && record.mode === "preserve-graph");
		const result = mergeFamily(L, to.family, received, { from, carrier, now: this.now(to) }, () => [to.family]);
		this.over += result.full;
		to.family = result.family;
		const here = new Set(allVersions(to.family).flatMap((v) => v.messages.map((m) => m.id)));
		for (const record of kept) if (to.family.deletes.some((now) => now.cancelled && deleteKey(now) === deleteKey(record))) for (const id of record.messageIds) if (!here.has(id)) for (const old of ownDeletes(to)) to.spared.add(`${deleteKey(old)} ${id}`);
		const after = visible(to);
		for (const id of before) {
			if (after.has(id)) continue;
			const evidence = evidenceOf(to, id);
			if (evidence.some((messageId) => isKept(to, messageId))) this.wrong ??= `${to.name} hides an idea that the learner kept`;
			const inNotice = result.movedToTrash.some((v) => evidence.some((messageId) => messageId === "" || v.messages.some((m) => m.id === messageId)));
			if (!inNotice) this.wrong ??= `${to.name} hides an idea with no notice`;
		}
		const live = new Set(to.family.versions.flatMap((v) => v.messages.map((m) => m.id)));
		const lost = new Set(ownDeletes(to).flatMap((record) => record.messageIds.filter((id) => !isKept(to, id) && !to.spared.has(`${deleteKey(record)} ${id}`))));
		if ([...after].some((id) => evidenceOf(to, id).every((messageId) => lost.has(messageId) && !live.has(messageId)))) this.wrong ??= `${to.name} shows an idea that the learner deleted`;
		/** A hidden idea comes back only with a live lesson, a "keep" or a restore. */
		const isBack = (messageId: string): boolean => {
			const has = (record: WireDelete) => messageId === "" || record.messageIds.includes(messageId);
			const isKeptNow = to.family.deletes.some((record) => !record.cancelled && record.mode === "preserve-graph" && has(record));
			// Only a record that hid the idea before counts. After a restore it is cancelled.
			const isDeletedStill = held.some((old) => has(old) && to.family.deletes.some((record) => !record.cancelled && deleteKey(record) === deleteKey(old)));
			if (live.has(messageId) || isKeptNow || !isDeletedStill) return true;
			// An idea with no message id also comes back with the lesson, or with another line of it.
			const lines = [...to.lines.nodes, ...to.lines.chains].flatMap((line) => line.provenance.map((point) => point.messageId));
			return messageId === "" && (live.size > 0 || lines.some((id) => id !== "" && !hides(to, id)));
		};
		if ([...after].some((id) => !before.has(id) && !evidenceOf(to, id).some(isBack))) this.wrong ??= `${to.name} shows an idea that another device deleted`;
		const pending = new Set(to.family.trash.filter((entry) => entry.daysLeft === null).map((entry) => trashKey(entry.version)));
		if (result.movedToTrash.some((v) => !pending.has(trashKey(v)))) this.wrong ??= `${to.name} counts the days before the notice`;
		return result.early;
	}
	takeStrange(to: Device, id: string, deletes: WireDelete[], carrier: string, from: DeviceKind): void {
		const result = mergeFamily(id, to.strange.get(id) ?? null, parseFamily(sent({ versions: [], deletes }), id, from), { from, carrier, now: this.now(to) }, () => [to.family, ...to.strange.values()]);
		to.strange.set(id, result.family);
	}
	takeFolders(to: Device, body: unknown, carrier: string, from: DeviceKind): boolean {
		const received = parseOrganization(sent(body));
		assert.deepEqual(parseOrganization(sent(received)), received);
		const result = mergeOrganization(to.folders, received, new Set(), { from, carrier, now: this.now(to) });
		this.over += result.full;
		to.folders = result.organization;
		return result.early;
	}
	takeGraph(to: Device, body: unknown, carrier: string, from: DeviceKind) {
		const [files, shown] = [inFiles(to), visible(to)];
		const result = receiveGraph(sent(body), to, { from, carrier, now: this.now(to), removed: { ids: [], notes: [] }, familyOf: familyOf(to) });
		this.over += result.skipped.filter((line) => line.reason === "full").length + (result.received.cut ?? 0);
		to.lines = result.lines;
		to.notes = result.notes;
		const [later, still] = [inFiles(to), visible(to)];
		if ([...files].some((key) => !later.has(key))) this.wrong ??= `a request removes a line of ${to.name}`;
		if ([...shown].some((id) => !still.has(id))) this.wrong ??= `a graph hides an idea of ${to.name}`;
		return result;
	}
	/** Versions leave the Trash. `isAgreed` says whether the learner agreed to lose the ideas of a message. */
	erase(d: Device, gone: LeftTrash, isAgreed: (messageId: string) => boolean): void {
		const before = d.lines;
		const names = [...d.states.keys()];
		const { lines, states } = eraseAfterTrash(d.lines, [gone], [...d.states.values()]);
		const left = new Set(lines.nodes.map((line) => line.id));
		const nameOf = (line: GraphChain) => [line.id, ...line.premises, line.conclusion].join(" ");
		const leftChains = new Set(lines.chains.map(nameOf));
		// An argument also leaves with one of its ideas.
		const erased = [...before.nodes.filter((line) => !left.has(line.id)), ...before.chains.filter((line) => !leftChains.has(nameOf(line)) && [...line.premises, line.conclusion].every((id) => left.has(id)))];
		for (const line of erased) {
			const evidence = line.provenance.map((point) => point.messageId);
			if (evidence.some((id) => isKept(d, id))) this.wrong ??= `${d.name} erases a line that the learner kept`;
			if (!evidence.every(isAgreed)) this.wrong ??= `${d.name} erases a line with no notice`;
		}
		d.family = gone.family;
		d.lines = lines;
		d.states = new Map(names.map((name, i) => [name, states[i]!]));
	}
	/** One sync of all data. It gives the number of transfers. */
	sync(phone: Device, computer: Device): number {
		for (const d of [phone, computer]) d.family = correctNumbers(d.family, this.now(d));
		let transfers = 0;
		const both = (kind: string, hash: (d: Device) => string, give: (from: Device, to: Device) => boolean) => {
			const saved = phone.settled.get(`${kind} ${computer.name}`) ?? null;
			if (!mustSync(hash(phone), hash(computer), saved, this.now(phone))) return;
			transfers++;
			const before = this.over;
			const sentHash = hash(phone);
			const early = [give(phone, computer), give(computer, phone)].includes(true);
			phone.full.set(`${kind} ${computer.name}`, this.over - before);
			phone.settled.set(`${kind} ${computer.name}`, settledHashes({ sent: sentHash, received: hash(computer), early, now: this.now(phone) }));
		};
		both("family", familyHashes, (from, to) => this.takeFamily(to, familyBody(from), from.name, from.kind));
		both("folders", (d) => organizationHash(d.folders), (from, to) => this.takeFolders(to, wireOrganization(from.folders), from.name, from.kind));
		return transfers + this.syncGraph(phone, computer);
	}
	private syncGraph(phone: Device, computer: Device): number {
		const saved = phone.states.get(computer.name) ?? null;
		const mine = wireGraph(phone.lines, phone.notes, undefined, computer.name);
		const isSettled = !mustSync(familyHashes(phone), familyHashes(computer), phone.settled.get(`family ${computer.name}`) ?? null, this.now(phone));
		const agreed = (id: string) => (id === L && isSettled ? phone.family : undefined);
		const out = graphToSend(mine, saved, agreed, this.now(phone));
		const before = this.over;
		const skipped = out ? this.takeGraph(computer, out, phone.name, "phone").skipped : [];
		if (out) phone.full.set(`graph up ${computer.name}`, this.over - before);
		const middle = this.over;
		const theirs = wireGraph(computer.lines, computer.notes);
		const hash = graphHash(theirs);
		const isNew = mustGetGraph(saved, hash, this.now(phone));
		const got = isNew ? this.takeGraph(phone, theirs, computer.name, "computer") : undefined;
		phone.states.set(computer.name, graphStateAfter(mine, saved, out, { skipped, hash, ...(got ? { got } : {}) }, agreed, this.now(phone)));
		// Each direction has its own reason. An upload does not clear the reason of the last download.
		if (isNew) phone.full.set(`graph ${computer.name}`, this.over - middle);
		return Number(out !== null) + Number(isNew);
	}
}

/** With `isTrash`, half of the steps are short attacks on the ideas of deleted lessons. Random steps make these too rarely. */
function run(seed: number, small: boolean, isTrash = false): string | null {
	const { below, pick, chance } = random(seed);
	const world = new World();
	let count = 0;
	const next = () => ++count;
	const base = version([user("a", { timestamp: 1 })], { sideChats: [thread("base", "a", [])] });
	const a = newDevice("a", "computer", base);
	const b = newDevice("b", "computer", { ...base, carrier: "p" });
	const p = newDevice("p", "phone", { ...base, carrier: "a" });
	const q = newDevice("q", "phone", { ...base, carrier: "a" });
	const devices = [a, b, p, q];
	pick(devices).offset = pick([0, 0.4, 1.5, 2.5, -0.4, -1.5, -2.5]) * DAY_MS;
	const clockOf = (d: Device) => clock(d.kind, world.now(d));
	const pairs = [[p, a], [p, b], [q, a], [q, b]] as const;
	const partners = (d: Device) => pairs.flatMap(([phone, computer]) => (d === phone ? [computer] : d === computer ? [phone] : []));
	/** The items of the learner, by the device where the learner made or changed them last. */
	const own = { folders: new Map<string, Device>(), nodes: new Map<string, Device>(), chats: new Map<string, Device>(), versions: new Map<string, Device>(), deletes: new Map<string, Device>(), chains: new Map<string, Device>(), notes: new Map<string, Device>() };
	/** A version with a new name by the learner is a version of the learner. */
	const renames = new Map<Device, number>();

	/** The folders that the learner made or changed on each device. */
	const changedFolders = new Set<string>();
	const learn = (d: Device, what = below(14)) => {
		if (what === 0) {
			const made = { ...folder(next(), nextChange(0, world.now(d))), by: d.kind };
			d.folders = { ...d.folders, folders: [...d.folders.folders, made] };
			own.folders.set(made.id, d);
			changedFolders.add(`${d.name} ${made.id}`);
		} else if (what === 1 && d.folders.folders.length > 0) {
			// A change of a folder, also of one that came from another device.
			const old = pick(d.folders.folders);
			const changed = { ...asOwn<SyncFolder>(old), value: { ...old.value, name: `by ${d.name}` }, change: nextChange(old.change, world.now(d)), by: d.kind };
			d.folders = { ...d.folders, folders: d.folders.folders.map((f) => (f === old ? changed : f)) };
			own.folders.set(old.id, d);
			changedFolders.add(`${d.name} ${old.id}`);
		} else if (what === 2) {
			const made = node(next(), [], messageOf(d));
			d.lines = { ...d.lines, nodes: [...d.lines.nodes, made] };
			own.nodes.set(lineHash("nodes", made), d);
		} else if (what === 8) {
			const made = [node(next(), [], messageOf(d)), node(next(), [], messageOf(d))] as const;
			const link = argument(next(), made[0].id, made[1].id, messageOf(d));
			d.lines = { ...d.lines, nodes: [...d.lines.nodes, ...made], chains: [...d.lines.chains, link] };
			for (const line of made) own.nodes.set(lineHash("nodes", line), d);
			own.chains.set(lineHash("chains", link), d);
		} else if (what === 9) {
			const made = note(next(), world.now(d));
			d.notes = [...d.notes, made];
			own.notes.set(made.id, d);
		} else if (what === 10 && d.family.versions.length > 0) {
			const old = pick(d.family.versions);
			d.family = { ...d.family, versions: d.family.versions.map((v) => (v === old ? renameVersion(old, `by ${d.name} ${next()}`, clockOf(d)) : v)) };
			renames.set(d, (renames.get(d) ?? 0) + 1);
		} else if (what === 11) {
			// "OK" on the notice. The learner sees which ideas are hidden.
			const shown = d.family.trash.filter((entry) => entry.daysLeft === null);
			for (const { version: v } of shown) for (const m of v.messages) if (hides(d, m.id)) d.agreed.add(m.id);
			if (shown.length > 0 && hidesRest(d)) d.agreed.add("");
			d.family = startTrashDays(d.family, new Set(shown.map((entry) => trashKey(entry.version))));
		} else if (what === 12) {
			for (let day = 0; day < 30; day++) leave(d, passTrashDay(d.family), (id) => d.agreed.has(id));
		} else if (what === 13) {
			learnEmptyTrash(d);
		} else if (what === 3) {
			const id = `m${next()}`;
			const made = version([...base.messages, user(id)]);
			d.family = mergeOwn(d, made);
			own.versions.set(id, d);
		} else if (what === 4 && d.family.versions.length > 0) {
			// A new side chat, or a message in a side chat of any device.
			const id = `t${next()}`;
			const [first, ...rest] = d.family.versions;
			const chats = first!.sideChats;
			const old = chance(0.5) && chats.length > 0 ? pick(chats) : null;
			const text = thread(id, "a", [id]).messages;
			d.family = { ...d.family, versions: [{ ...first!, sideChats: old ? chats.map((chat) => (chat === old ? { ...chat, messages: [...chat.messages, ...text] } : chat)) : [...chats, thread(id, "a", [id])] }, ...rest] };
			own.chats.set(id, d);
		} else if (what === 5 && d.family.versions.length > 0) {
			deleteLesson(d, pick(d.family.versions), chance(0.5) ? "delete-nodes" : "preserve-graph");
		} else if (what === 7 && d.family.versions.length > 0) {
			// The next message in a lesson of any device. The lesson can get too large to travel.
			const old = pick(d.family.versions);
			const id = `m${next()}`;
			d.family = continueVersion(d.family, old, { messages: [...old.messages, user(id, { content: "x".repeat(pick(small ? [1, 100, 1000, 2000] : [1, 100])) })] }, clockOf(d));
			own.versions.set(id, d);
		} else if (what === 6 && d.family.trash.length > 0) d.family = restoreVersion(d.family, pick(d.family.trash).version, clockOf(d));
	};
	/** A lesson with an idea, which the learner deletes at once. Alone, random steps make this too rarely. */
	const learnAndDelete = (d: Device) => {
		const id = `m${next()}`;
		const made = version([...base.messages, user(id)]);
		const idea = node(next(), [], id);
		d.family = mergeOwn(d, made);
		own.versions.set(id, d);
		d.lines = { ...d.lines, nodes: [...d.lines.nodes, idea] };
		own.nodes.set(lineHash("nodes", idea), d);
		const old = d.family.versions.find((v) => v.messages.some((m) => m.id === id));
		if (old) deleteLesson(d, old, chance(0.7) ? "preserve-graph" : "delete-nodes");
	};
	const deleteLesson = (d: Device, old: SyncVersion, mode: WireDelete["mode"]) => {
		const id = `d${next()}`;
		d.family = deleteVersion(d.family, old, mode, id, clockOf(d));
		// The learner also agrees to lose the ideas of this lesson that have no message id.
		if (mode === "delete-nodes") for (const id of [...old.messages.map((m) => m.id), ""]) d.agreed.add(id);
		own.deletes.set(id, d);
	};
	const mergeOwn = (d: Device, made: SyncVersion): SyncFamily => {
		const all = { ...d.family, versions: [...d.family.versions, made] };
		return mergeFamily(L, all, { versions: [], deletes: [] }, { from: d.kind === "phone" ? "computer" : "phone", carrier: "none", now: world.now(d) }, () => []).family;
	};
	/** A message of a lesson of this device, or none, as in the older lines. */
	const messageOf = (d: Device): string => (d.family.versions.length > 0 && chance(0.6) ? pick(coreIdsOf(pick(d.family.versions).messages).concat("")) : "");
	/** Versions leave the Trash. The test forgets the items of the learner that left with them. */
	const leave = (d: Device, gone: LeftTrash, isAgreed: (messageId: string) => boolean) => {
		world.erase(d, gone, isAgreed);
		const leftIds = new Set(gone.left.filter(isOwn).flatMap((v) => v.messages.map((m) => m.id)));
		const files = inFiles(d);
		// A message can stay in a version of another device, but the lesson of the learner left.
		const lessons = new Set(allVersions(d.family).filter(isOwn).flatMap((v) => v.messages.map((m) => m.id)));
		const messages = new Set(allVersions(d.family).flatMap((v) => [...v.messages.map((m) => m.id), ...v.sideChats.flatMap((chat) => chat.messages.map((m) => m.id))]));
		for (const [items, here] of [[own.nodes, files], [own.chains, files], [own.versions, lessons], [own.chats, messages]] as const) for (const [id, maker] of items) if (maker === d && !here.has(id) && (items !== own.versions || leftIds.has(id))) items.delete(id);
	};
	/** One request of a hostile device, with a mix of all that it can send. It gives a problem of rule (d). */
	const attack = (d: Device): string | null => {
		const from = d.kind === "phone" ? "computer" : "phone";
		const name = chance(0.8) ? `bad ${from}` : `worse ${from}`;
		const relayed = (): Mark => (chance(0.4) ? { relayed: true } : {});
		const list = <T extends object>(make: (i: number) => T, many = small ? below(25) : 2) => Array.from({ length: many }, (_, i): T & Mark => ({ ...make(i), ...relayed() }));
		/** Many texts are near the limit of a list, so two of them together are over it. */
		const long = () => (small && chance(0.3) ? pick(["x", "\u0001", "字"]).repeat(pick([below(900), 150, 1200, 1800])) : "");
		const what = below(6);
		if (what === 0) {
			const known = d.folders.folders.length > 0 && chance(0.5) ? pick(d.folders.folders) : null;
			const change = (known?.change ?? 0) + 1;
			const update = known ? [{ ...folder(Number.parseInt(known.id.slice(-12), 16), change, `false${long()}`), by: from }] : [];
			const places = list(() => ({ id: `src_${hex(next())}`, value: { folderId: null, name: `n${long()}` }, change: 1, by: from as DeviceKind }));
			world.takeFolders(d, { folders: [...list(() => folder(next(), 1 + below(5), `x${long()}`)), ...update], placements: places }, name, from);
			if (known && d.folders.folders.find((f) => f.id === known.id)!.change < change) return "an update of a known folder did not pass";
			return null;
		}
		const known = allVersions(d.family);
		if (what === 1) {
			const ids = known.flatMap((v) => coreIdsOf(v.messages)).concat("", "x");
			const nodes = list(() => ({ ...node(next(), Array.from({ length: below(small ? 60 : 4) }, () => ""), pick(ids)), statement: `s${long()}` }));
			const ideas = [...nodes, ...d.lines.nodes].map((line) => line.id).concat("n_ffffffffffff");
			const chains = list(() => argument(chance(0.3) && d.lines.chains.length > 0 ? Number.parseInt(pick(d.lines.chains).id.slice(4, 16), 16) : next(), pick(ideas), pick(ideas), pick(ids)), below(6));
			world.takeGraph(d, { nodes, chains, coverage: [], checkpoints: [], notes: list(() => ({ ...note(next(), world.time + pick([-1, 0, 5]) * DAY_MS) }), below(4)), ...(small && chance(0.2) ? { cut: 1 } : {}) }, name, from);
			return null;
		}
		if (what === 2) {
			const id = `chat_mv27rrra_${String(below(5)).padStart(8, "0")}`;
			const records = list((): WireDelete => ({ id: `r${next()}`, family: id, messageIds: Array.from({ length: 1 + below(30) }, (_, k) => `y${k}`), mode: "delete-nodes", cancelled: chance(0.5) }));
			if (records.length > 0) world.takeStrange(d, id, records, name, from);
			return null;
		}
		// Versions, delete records and all items in one request. They can support each other.
		const texts = (messages: LhMessage[]) => messages.map((m) => (m.role === "user" && chance(0.4) ? user(m.id, { content: `false${long()}`, timestamp: m.timestamp }) : wireMessage(m)));
		const starts = [base, ...known];
		const chats = () => [
			...list(() => ({ ...thread(`s${next()}`, "a", []), anchor: { messageId: "a", partId: "p", blockIndex: 0, blockText: `b${long()}` }, messages: list(() => ({ id: `n${next()}`, role: "user" as const, text: `t${long()}`, at: iso(1) }), below(6)) }), below(8)),
			...(chance(0.4) ? [{ ...thread("base", "a", []), messages: list(() => ({ id: `n${next()}`, role: "user" as const, text: long(), at: iso(1) })) }] : []),
		];
		const pictures = () => Object.fromEntries(list(() => ({ mimeType: "image/png" as const, data: "", width: 1, height: 1 }), below(12)).map((image) => [next().toString(16).padStart(64, "0"), image]));
		const all = list(
			() => {
				const steer = () => custom(`c${next()}`, "subagent-steer", "x", { jobId: "j", kind: "demo", toolCallId: "c", result: { title: "t" }, ui: { text: long() } });
				const file = () => result(`p${next()}`, "c", "read", "x", { details: { path: `/${long()}/a.pdf` } });
				const end = pick([() => [steer()], () => [file()], () => [user(`f${next()}`, { content: `text ${long()}` })], () => [failed(`e${next()}`)], () => [], () => [user(`f${next()}`), failed(`e${next()}`)]])();
				return version([...texts(pick(starts).messages), ...end], { sideChats: chats(), turns: list(() => turn(`u${next()}`, pick(["a", "none"])), below(20)), extractions: list(() => extraction(next()), below(20)), imageSnapshots: pictures() });
			},
			small ? below(12) : 2,
		);
		// The parser refuses the complete body when one version is too large.
		const isGood = (v: SyncVersion): boolean => {
			try {
				parseVersion(sent(v), from);
				return true;
			} catch {
				return false;
			}
		};
		const versions = all.filter(isGood);
		const coverable = [...versions, ...(chance(0.3) ? known : [])];
		const deletes = list((i): WireDelete => ({ id: `r${next()}`, family: L, messageIds: [...new Set([...(coverable.length > 0 && chance(0.7) ? coreIdsOf(pick(coverable).messages) : []), ...Array.from({ length: 1 + (small && chance(0.3) ? below(60) : 0) }, (_, k) => `x${i}_${k}`)])], mode: chance(0.5) ? "delete-nodes" : "preserve-graph", cancelled: chance(0.6) }));
		// An attack on the ideas of a lesson that is in the Trash, or that left it.
		const gone = [...d.family.trash.map((entry) => coreIdsOf(entry.version.messages)), ...d.family.deletes.filter(isOwn).map((record) => record.messageIds)];
		if (gone.length > 0 && chance(0.5)) deletes.push({ id: `r${next()}`, family: L, messageIds: pick(gone), mode: "delete-nodes", cancelled: false });
		const mine = d.family.deletes.filter((record) => isOwn(record) && record.mode === "preserve-graph" && !record.cancelled);
		const cancel = d.family.deletes.length > 0 && chance(0.3) ? pick(mine.length > 0 && chance(0.5) ? mine : d.family.deletes) : null;
		const again = cancel ? [{ id: cancel.id, family: L, messageIds: cancel.messageIds, mode: cancel.mode, cancelled: true }] : [];
		const continued = versions.at(-1) && known.length > 0 ? pick(known) : null;
		const longer = continued ? version([...texts(continued.messages), user(`g${next()}`)]) : null;
		const more = longer && isGood(longer) ? [longer] : [];
		if (versions.length + deletes.length + again.length + more.length === 0) return null;
		const before = new Set(d.family.deletes.map(deleteKey));
		world.takeFamily(d, { versions: [...more, ...versions].slice(0, 40), deletes: [...again, ...deletes.filter((record) => record.id !== again[0]?.id)] }, name, from);
		// (c) A full device gets place only for a record that deletes a lesson that was here before the request.
		for (const mark of [undefined, true]) {
			const group = d.family.deletes.filter((record) => record.carrier === name && record.relayed === mark);
			const over = group.filter((record, i) => !before.has(deleteKey(record)) && overLimit(group.slice(0, i + 1).map(wireOf), "deletes", 2) !== null);
			if (over.some((record) => !known.some((v) => recordHas(record, coreIdsOf(v.messages))))) return `${name} got place for a record with no effect`;
		}
		if (again[0] && !d.family.deletes.some((record) => deleteKey(record) === deleteKey(again[0]!) && record.cancelled)) return "a cancelled record did not pass";
		const last = more[0]?.messages.at(-1)!.id;
		const isDead = more[0] && isDeleted(coreIdsOf(more[0].messages), d.family.deletes);
		const isRoom = more[0] && isSmall({ ...more[0], messages: [...continued!.messages, more[0].messages.at(-1)!] });
		if (last && isRoom && !isDead && !allVersions(d.family).some((v) => v.messages.some((m) => m.id === last))) return "the next message of a known lesson did not pass";
		return null;
	};
	/** Two lessons with one shared message and an idea for it, which the learner deletes with two choices. */
	const learnTwo = (d: Device) => {
		const [shared, ...ends] = [`m${next()}`, `m${next()}`, `m${next()}`] as const;
		for (const end of ends) {
			d.family = mergeOwn(d, version([...base.messages, user(shared), user(end)]));
			own.versions.set(end, d);
		}
		own.versions.set(shared, d);
		learnIdea(d, shared);
		for (const end of ends) {
			const old = d.family.versions.find((v) => v.messages.some((m) => m.id === end));
			if (old) deleteLesson(d, old, chance(0.5) ? "preserve-graph" : "delete-nodes");
		}
	};
	const learnIdea = (d: Device, messageId: string) => {
		const idea = node(next(), [], messageId);
		d.lines = { ...d.lines, nodes: [...d.lines.nodes, idea] };
		own.nodes.set(lineHash("nodes", idea), d);
	};
	const learnEmptyTrash = (d: Device) => {
		const hidden = new Set(allVersions(d.family).flatMap((v) => v.messages.map((m) => m.id)).filter((id) => hides(d, id)).concat(hidesRest(d) ? [""] : []));
		leave(d, emptyTrash(d.family), (id) => hidden.has(id));
	};
	/** A small attack: one false lesson, one delete record for a known lesson, or one cancel. */
	const trick = (d: Device) => {
		const from = d.kind === "phone" ? "computer" : "phone";
		const known = allVersions(d.family).filter((v) => v.messages.length > 1);
		const what = below(4);
		const versions = what === 0 ? [version([user(`z${next()}`)])] : [];
		const deletes: WireDelete[] = [];
		if (what > 0 && what < 3 && known.length > 0) deletes.push({ id: `r${next()}`, family: L, messageIds: coreIdsOf(pick(known).messages), mode: what === 1 ? "delete-nodes" : "preserve-graph", cancelled: false });
		const keeps = d.family.deletes.filter((record) => record.mode === "preserve-graph" && !record.cancelled);
		if (what === 3 && keeps.length > 0) {
			const { id, messageIds, mode } = pick(keeps);
			deletes.push({ id, family: L, messageIds, mode, cancelled: true });
		}
		if (versions.length + deletes.length > 0) world.takeFamily(d, { versions, deletes }, `bad ${from}`, from);
	};
	const trashStep = (d: Device) => {
		const what = below(8);
		const known = allVersions(d.family).flatMap((v) => coreIdsOf(v.messages));
		if (what === 0) learnTwo(d);
		else if (what === 1) learnEmptyTrash(d);
		else if (what === 2) learnIdea(d, pick([...known, ""]));
		else trick(d);
	};
	/** One device gets most attacks, so its lists are full in many runs. */
	const target = pick(devices);
	let step = 0;
	/** In half of the runs, the ideas of a deleted lesson are the target. */
	if (chance(0.5)) learnAndDelete(target);
	/** The items of the learner are here and have no mark, and they are in the body for another device. */
	/** (b) No item of another device gets the mark of the learner. */
	const falseMark = (d: Device): string | null => {
		if (d.lines.nodes.some((line) => isOwn(line) && own.nodes.get(lineHash("nodes", line)) !== d)) return "an idea of another device has the mark of the learner";
		if (d.family.deletes.some((record) => isOwn(record) && own.deletes.get(record.id) !== d)) return "a delete of another device has the mark of the learner";
		if (d.folders.folders.some((item) => isOwn(item) && !changedFolders.has(`${d.name} ${item.id}`))) return "a folder of another device has the mark of the learner";
		const made = [...own.versions.values()].filter((maker) => maker === d).length + Number(d === a) + (renames.get(d) ?? 0);
		if (allVersions(d.family).filter(isOwn).length > made) return "a lesson of another device has the mark of the learner";
		return allVersions(d.family).some((v) => v.sideChats.some((chat) => chat.messages.some((m) => isOwn(m) && own.chats.get(m.id) !== d))) ? "a side chat of another device has the mark of the learner" : null;
	};
	const checked = new Map<Device, Device>();
	const check = (when: string): string | null => {
		for (const d of devices) {
			const seen = checked.get(d);
			if (seen?.family === d.family && seen.folders === d.folders && seen.lines === d.lines && seen.notes === d.notes) continue;
			checked.set(d, { ...d });
			const shown = visible(d);
			if (d.lines.nodes.some((line) => !shown.has(line.id) && line.provenance.some((point) => isKept(d, point.messageId)))) return `${when}: ${d.name} hides an idea that the learner kept`;
			const problem = badBody(d) ?? badShare(d) ?? falseMark(d);
			if (problem) return `${when}: ${d.name}: ${problem}`;
		}
		for (const [id, d] of own.folders) {
			const mine = d.folders.folders.find((f) => f.id === id);
			if (!mine || !isOwn(mine)) return `${when}: ${d.name} lost its folder`;
			if (!wireOrganization(d.folders).folders.some((f) => f.id === id && !f.relayed)) return `${when}: a folder of ${d.name} does not travel`;
		}
		for (const [hash, d] of own.nodes) {
			const has = (lines: GraphLines) => lines.nodes.some((line: Marked<GraphNode>) => isOwn(line) && !line.relayed && lineHash("nodes", line) === hash);
			if (!has(d.lines) || !has(wireGraph(d.lines, d.notes))) return `${when}: ${d.name} lost its idea`;
		}
		for (const [hash, d] of own.chains) {
			const has = (lines: GraphLines) => lines.chains.some((line: Marked<GraphChain>) => isOwn(line) && !line.relayed && lineHash("chains", line) === hash);
			if (!has(d.lines) || !has(wireGraph(d.lines, d.notes))) return `${when}: ${d.name} lost its argument`;
		}
		for (const [id, d] of own.notes) if (!d.notes.some((item) => item.id === id && isOwn(item)) || !wireGraph(d.lines, d.notes).notes.some((item) => item.id === id && !item.relayed)) return `${when}: ${d.name} lost its note`;
		for (const [id, d] of own.deletes) {
			const record = d.family.deletes.find((r) => r.id === id);
			if (!record || !isOwn(record) || !wireDeletes(d.family).some((r) => deleteKey(r) === deleteKey(record) && r.cancelled === record.cancelled)) return `${when}: ${d.name} lost its delete`;
		}
		for (const [id, d] of own.versions) {
			const has = (versions: SyncVersion[]) => versions.some((v) => v.messages.some((m) => m.id === id));
			if (!has(allVersions(d.family))) return `${when}: ${d.name} lost its lesson`;
			if (!has(allVersions(d.family).filter(isOwn))) return `${when}: the lesson of ${d.name} lost its mark`;
			const small = d.family.versions.filter((v) => isOwn(v) && isSmall(v));
			if (has(small) && !has(versionsToSend(d.family).filter(isOwn))) return `${when}: a lesson of ${d.name} does not travel`;
		}
		for (const [id, d] of own.chats) {
			const of = (versions: SyncVersion[]) => versions.flatMap((v) => v.sideChats.flatMap((chat) => chat.messages)).filter((message) => message.id === id);
			const mine = of(allVersions(d.family));
			if (mine.length === 0 || !mine.every(isOwn)) return `${when}: ${d.name} lost its side chat`;
			// A side chat of another device can have a large text at its start. When it has no place, the app shows it.
			const inOwn = d.family.versions.some((v) => v.sideChats.some((chat) => isOwn(chat) && chat.messages.some((m) => m.id === id)));
			if (of(versionsToSend(d.family)).length > 0 && of(familyBody(d).versions).length === 0 && (inOwn || leftOut(d.family).tooMany === 0)) return `${when}: a side chat of ${d.name} does not travel`;
		}
		return null;
	};
	for (; step < 35; step++) {
		let wrong: string | null = null;
		if (chance(0.3)) world.time += pick([0.01, 0.4, 1.2]) * DAY_MS;
		if (isTrash && chance(0.5)) trashStep(target);
		else if (chance(0.25)) chance(0.2) ? learnAndDelete(pick(devices)) : learn(pick(devices));
		else if (chance(0.5)) wrong = attack(chance(0.7) ? target : pick(devices));
		else world.sync(...(pick(pairs) as [Device, Device]));
		const problem = wrong ?? (world.wrong ? `step ${step}: ${world.wrong}` : check(`step ${step}`));
		if (problem) return problem;
	}
	// The wrong clock is correct now. The refusals because of the time pass on a later day.
	for (const d of devices) d.offset = 0;
	const settle = (when: string): string | null => {
		let transfers = 1;
		for (let round = 0; transfers > 0; round++) {
			if (round === 30) return `${when}: the syncs do not end`;
			transfers = pairs.reduce((sum, [phone, computer]) => sum + world.sync(phone, computer), 0);
			const problem = world.wrong ?? check(`${when}, round ${round}`);
			if (problem) return problem;
		}
		return null;
	};
	const first = settle("same day");
	if (first) return first;
	world.time += 2 * DAY_MS;
	const second = settle("later");
	if (second) return second;
	world.time += 5 * DAY_MS;
	if (pairs.some(([phone, computer]) => world.sync(phone, computer) > 0)) return "a new day starts a transfer with nothing new";
	// Each device that syncs with the device of the learner has the item, with the last change.
	for (const [id, d] of own.folders)
		for (const other of partners(d)) {
			const [mine, theirs] = [d, other].map((x) => x.folders.folders.find((f) => f.id === id));
			if (!theirs || theirs.change < mine!.change) return `a folder of ${d.name} is not on ${other.name}`;
		}
	/** A computer takes a line from a phone only when it knows the message. The phone shows each line that waits. */
	const waits = (hash: string, d: Device, other: Device) => d.states.get(other.name)?.skipped.some((line) => line.hash === hash && line.reason === "waiting") ?? false;
	const isLimited = (d: Device, other: Device) => leftOutOf(d) + leftOutOf(other) + [d, other].reduce((sum, x) => sum + [...x.full.values()].reduce((all, n) => all + n, 0), 0) > 0;
	for (const [items, kind] of [[own.nodes, "nodes"], [own.chains, "chains"]] as const)
		for (const [hash, d] of items)
			for (const other of partners(d)) if (!other.lines[kind].some((line) => lineHash(kind, line) === hash) && !(waits(hash, d, other) && isLimited(d, other))) return `a line (${kind}) of ${d.name} is not on ${other.name}`;
	for (const [id, d] of own.notes) for (const other of partners(d)) if (!other.notes.some((item) => item.id === id)) return `a note of ${d.name} is not on ${other.name}`;
	/** The lesson is too large with the texts that the other device has for its messages. The app shows it. */
	const stopped = (id: string, d: Device, other: Device) => {
		const texts = new Map([...allVersions(other.family), ...allVersions(d.family)].flatMap((v) => v.messages.map((m) => [m.id, m] as const)).reverse());
		return d.family.versions.filter((v) => v.messages.some((m) => m.id === id) || v.sideChats.some((chat) => chat.messages.some((m) => m.id === id))).every((v) => !isSmall(v) || !isSmall({ ...v, messages: v.messages.map((m) => texts.get(m.id)!) }));
	};
	/**
	 * A record of a hostile device deletes the lesson on the other device, and the
	 * delete lists are full. Either this record has no place in the body, or its
	 * cancel by a restore has none. The app shows it.
	 */
	const blocked = (id: string, d: Device, other: Device) => {
		const staysOn = (x: Device) => {
			const travels = new Set(wireDeletes(x.family).map(deleteKey));
			return leftOut(x.family).tooMany > 0 ? x.family.deletes.filter((record) => /^(bad|worse) /.test(record.carrier ?? "") && !travels.has(deleteKey(record))) : [];
		};
		const cancels = new Set(staysOn(d).filter((record) => record.cancelled && record.applied && allVersions(other.family).every((v) => !recordHas(record, coreIdsOf(v.messages)))).map(deleteKey));
		const stays = [...staysOn(other), ...other.family.deletes.filter((record) => cancels.has(deleteKey(record)))];
		return d.family.versions.filter((v) => v.messages.some((m) => m.id === id)).every((v) => isDeleted(coreIdsOf(v.messages), stays));
	};
	for (const [id, d] of own.versions) {
		const isLive = d.family.versions.some((v) => v.messages.some((m) => m.id === id));
		for (const other of partners(d)) if (isLive && !stopped(id, d, other) && !blocked(id, d, other) && ![...other.family.versions, ...other.family.trash.map((entry) => entry.version)].some((v) => v.messages.some((m) => m.id === id))) return `a lesson of ${d.name} is not on ${other.name}`;
	}
	for (const [id, d] of own.deletes) {
		const record = d.family.deletes.find((r) => r.id === id)!;
		for (const other of partners(d)) {
			if (!record.cancelled && other.family.versions.some((v) => isDeleted(coreIdsOf(v.messages), [record]))) return `a delete of ${d.name} does nothing on ${other.name}`;
			if (record.cancelled && other.family.deletes.some((r) => r.id === id && !r.cancelled)) return `a restore of ${d.name} is not on ${other.name}`;
		}
	}
	for (const [id, d] of own.chats) {
		const has = (x: Device) => [...x.family.versions, ...x.family.trash.map((entry) => entry.version)].some((v) => v.sideChats.some((t) => t.messages.some((m) => m.id === id)));
		if (!has(d)) return `${d.name} lost its side chat`;
		if (!familyBody(d).versions.some((v) => v.sideChats.some((t) => t.messages.some((m) => m.id === id)))) continue;
		const isLive = d.family.versions.some((v) => v.sideChats.some((t) => t.messages.some((m) => m.id === id)));
		for (const other of partners(d)) if (isLive && !stopped(id, d, other) && !has(other)) return `a side chat of ${d.name} is not on ${other.name}`;
	}
	// (e) A difference has a reason that the app shows.
	for (const [phone, computer] of pairs) {
		const [mine, theirs] = [phone, computer].map((d) => new Set(d.lines.nodes.map((line) => lineHash("nodes", line))));
		const sameGraph = mine!.size === theirs!.size && [...mine!].every((hash) => theirs!.has(hash));
		const reasons: [string, boolean, number][] = [
			["family", familyHashes(phone) === familyHashes(computer), leftOutOf(phone) + leftOutOf(computer)],
			["folders", organizationHash(phone.folders) === organizationHash(computer.folders), placesLeftOut(phone.folders) + placesLeftOut(computer.folders)],
			["graph", sameGraph, (wireGraph(computer.lines, computer.notes).cut ?? 0) + (wireGraph(phone.lines, phone.notes, undefined, computer.name).cut ?? 0) + (phone.full.get(`graph up ${computer.name}`) ?? 0) + (phone.states.get(computer.name)?.skipped.length ?? 0)],
		];
		for (const [kind, same, left] of reasons) if (!same && left + (phone.full.get(`${kind} ${computer.name}`) ?? 0) === 0) return `${phone.name} and ${computer.name} have a different ${kind} with no reason`;
	}
	if (small) return null;
	if (world.over > 0) return "a run with large limits was over a limit";
	for (const [phone, computer] of pairs) if (familyHashes(phone) !== familyHashes(computer) || organizationHash(phone.folders) !== organizationHash(computer.folders)) return `${phone.name} and ${computer.name} are different`;
	return null;
}

/** Each run with a problem, and its seed. */
function problems(small: boolean, isTrash = false): string[] {
	const found: string[] = [];
	for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS && found.length < 5; seed++) {
		try {
			const problem = run(seed, small, isTrash);
			if (problem) found.push(`seed ${seed}: ${problem}`);
		} catch (error) {
			found.push(`seed ${seed}: ${(error as Error).stack}`);
		}
	}
	return found;
}

describe("the limits with hostile devices", () => {
	it(`small lists: ${RUNS} random runs from the seed ${FIRST_SEED}`, () => {
		setLimits(true);
		assert.deepEqual(problems(true), []);
	});
	it("large lists: nothing stays out, and all hashes agree", () => {
		setLimits(false);
		assert.deepEqual(problems(false), []);
	});
	it("attacks on the ideas of deleted lessons", () => {
		setLimits(false);
		assert.deepEqual(problems(false, true), []);
	});
});
