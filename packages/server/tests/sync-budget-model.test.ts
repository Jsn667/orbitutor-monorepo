/**
 * The property test of the limits (ADR 0005, section 9): two computers, two
 * phones, a hostile phone and a hostile computer, with very small lists, so that
 * each run is over a limit. It uses the real merge functions and the parser.
 *
 * With any hostile input: an item of the learner stays, keeps its mark, travels,
 * and arrives on each device that syncs with its own. A change by the learner
 * arrives too. The transfers end. With no list over a limit, all hashes agree.
 *
 * A long run: `npm run test:sync -w @orbitutor/server`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GraphNode } from "@orbitutor/core/contracts/graph";
import { asOwn, isOwn, mustSync, type Mark, type Marked, type SettledHashes } from "@orbitutor/core/sync/budget";
import { deleteKey, isDeleted, wireDeletes } from "@orbitutor/core/sync/deletes";
import { graphHash, lineHash, wireGraph, type GraphLines } from "@orbitutor/core/sync/graph-lines";
import { receiveGraph } from "@orbitutor/core/sync/graph-merge";
import { graphStateAfter, graphToSend, mustGetGraph, type GraphSyncState } from "@orbitutor/core/sync/graph-transfer";
import { deleteVersion, familyHash, mergeFamily, nameHash, newFamily, restoreVersion } from "@orbitutor/core/sync/lesson";
import { BUDGETS } from "@orbitutor/core/sync/limits";
import { emptyOrganization, mergeOrganization, organizationHash, wireOrganization, type SyncFolder, type SyncOrganization } from "@orbitutor/core/sync/organization";
import { parseFamily, parseOrganization } from "@orbitutor/core/sync/parse";
import type { DeviceKind, SyncFamily, SyncVersion, WireDelete } from "@orbitutor/core/sync/types";
import { coreIdsOf, versionsToSend, wireVersion } from "@orbitutor/core/sync/version";
import { random } from "./helpers/sync-random.ts";
import { clock, iso, NOW, sent, thread, turn, user, version } from "./helpers/sync-records.ts";

const RUNS = Math.min(Number(process.env.SYNC_RUNS ?? 15), 3000);
const FIRST_SEED = Number(process.env.SYNC_SEED ?? 0);
const L = "chat_mv27rrra_feff23b6";

const setLimits = (small: boolean): void => {
	const items = { versions: 20, deletes: 20, sideChats: 20, usage: 20, folders: 20, graph: 40 };
	for (const [name, count] of Object.entries(items)) (BUDGETS as unknown as Record<string, { items: number }>)[name] = { ...BUDGETS[name as keyof typeof items], items: small ? count : 1000 };
};

interface Device {
	name: string;
	kind: DeviceKind;
	family: SyncFamily;
	folders: SyncOrganization;
	lines: GraphLines;
	settled: Map<string, SettledHashes>;
	states: Map<string, GraphSyncState>;
}
const newDevice = (name: string, kind: DeviceKind, base: SyncVersion): Device => ({ name, kind, family: newFamily(L, [base]), folders: emptyOrganization(), lines: { nodes: [], chains: [], coverage: [], checkpoints: [] }, settled: new Map(), states: new Map() });
const hex = (n: number) => n.toString(16).padStart(12, "0");
const folder = (n: number, change: number, name = "x"): SyncFolder => ({ id: `folder_00000000-0000-0000-0000-${hex(n)}`, createdAt: iso(1), value: { name, parentId: null, deleted: false }, change, by: "computer" });
const node = (n: number, aliases: string[] = []): GraphNode => ({ id: `n_${hex(n)}`, name: "n", statement: "s", aliases, createdAt: iso(1), provenance: [{ chatId: L, messageId: "" }] });

const familyHashes = (d: Device) => `${familyHash(d.family)} ${nameHash(d.family)}`;
const familyBody = (d: Device) => ({ versions: versionsToSend(d.family).map((v) => wireVersion(v, d.kind)), deletes: wireDeletes(d.family) });

/** Counts what stayed out or had no place, so a run knows when it was over a limit. */
class World {
	over = 0;
	takeFamily(to: Device, body: unknown, carrier: string, from: DeviceKind): void {
		const result = mergeFamily(L, to.family, parseFamily(sent(body), L, from), { from, carrier, now: NOW }, () => [to.family]);
		this.over += result.full;
		to.family = result.family;
	}
	takeFolders(to: Device, body: unknown, carrier: string, from: DeviceKind): void {
		const result = mergeOrganization(to.folders, parseOrganization(sent(body)), new Set(), { from, carrier, now: NOW });
		this.over += result.full;
		to.folders = result.organization;
	}
	takeGraph(to: Device, body: unknown, carrier: string, from: DeviceKind) {
		const result = receiveGraph(sent(body), { lines: to.lines, notes: [] }, { from, carrier, now: NOW, removed: { ids: [], notes: [] }, familyOf: () => to.family });
		this.over += result.skipped.filter((line) => line.reason === "full").length + (result.received.cut ?? 0);
		to.lines = result.lines;
		return result;
	}
	/** One sync of all data. It gives the number of transfers. */
	sync(phone: Device, computer: Device): number {
		let transfers = 0;
		const both = (kind: string, hash: (d: Device) => string, give: (from: Device, to: Device) => void) => {
			const saved = phone.settled.get(`${kind} ${computer.name}`) ?? null;
			if (!mustSync(hash(phone), hash(computer), saved)) return;
			transfers++;
			give(phone, computer);
			give(computer, phone);
			phone.settled.set(`${kind} ${computer.name}`, { mine: hash(phone), theirs: hash(computer) });
		};
		both("family", familyHashes, (from, to) => this.takeFamily(to, familyBody(from), from.name, from.kind));
		both("folders", (d) => organizationHash(d.folders), (from, to) => this.takeFolders(to, wireOrganization(from.folders), from.name, from.kind));
		return transfers + this.syncGraph(phone, computer);
	}
	private syncGraph(phone: Device, computer: Device): number {
		const saved = phone.states.get(computer.name) ?? null;
		const mine = wireGraph(phone.lines, [], undefined, computer.name);
		const agreed = () => undefined;
		const out = graphToSend(mine, saved, agreed);
		const skipped = out ? this.takeGraph(computer, out, phone.name, "phone").skipped : [];
		const theirs = wireGraph(computer.lines, []);
		const hash = graphHash(theirs);
		const isNew = mustGetGraph(saved, hash);
		const graph = isNew ? this.takeGraph(phone, theirs, computer.name, "computer").received : undefined;
		phone.states.set(computer.name, graphStateAfter(mine, saved, out, { skipped, hash, ...(graph ? { graph } : {}) }, agreed));
		return Number(out !== null) + Number(isNew);
	}
}

function run(seed: number, small: boolean): string | null {
	const { below, pick, chance } = random(seed);
	const world = new World();
	let count = 0;
	const next = () => ++count;
	const base = version([user("a", { timestamp: 1 })]);
	const a = newDevice("a", "computer", base);
	const b = newDevice("b", "computer", { ...base, carrier: "p" });
	const p = newDevice("p", "phone", { ...base, carrier: "a" });
	const q = newDevice("q", "phone", { ...base, carrier: "a" });
	const devices = [a, b, p, q];
	const pairs = [[p, a], [p, b], [q, a], [q, b]] as const;
	const partners = (d: Device) => pairs.flatMap(([phone, computer]) => (d === phone ? [computer] : d === computer ? [phone] : []));
	/** The items of the learner, by the device where the learner made or changed them last. */
	const own = { folders: new Map<string, Device>(), nodes: new Map<string, Device>(), chats: new Map<string, Device>(), versions: new Map<string, Device>(), deletes: new Map<string, Device>() };

	const learn = (d: Device) => {
		const what = below(7);
		if (what === 0) {
			const made = folder(next(), step + 1);
			d.folders = { ...d.folders, folders: [...d.folders.folders, made] };
			own.folders.set(made.id, d);
		} else if (what === 1 && d.folders.folders.length > 0) {
			// A change of a folder, also of one that came from another device.
			const old = pick(d.folders.folders);
			const changed = { ...asOwn<SyncFolder>(old), value: { ...old.value, name: `by ${d.name}` }, change: Math.max(old.change + 1, 1000 + step), by: d.kind };
			d.folders = { ...d.folders, folders: d.folders.folders.map((f) => (f === old ? changed : f)) };
			own.folders.set(old.id, d);
		} else if (what === 2) {
			const made = node(next());
			d.lines = { ...d.lines, nodes: [...d.lines.nodes, made] };
			own.nodes.set(lineHash("nodes", made), d);
		} else if (what === 3) {
			const id = `m${next()}`;
			const made = version([...base.messages, user(id)]);
			d.family = mergeOwn(d, made);
			own.versions.set(id, d);
		} else if (what === 4 && d.family.versions.length > 0) {
			const id = `t${next()}`;
			const [first, ...rest] = d.family.versions;
			d.family = { ...d.family, versions: [{ ...first!, sideChats: [...first!.sideChats, thread(id, "a", ["1"])] }, ...rest] };
			own.chats.set(id, d);
		} else if (what === 5 && d.family.versions.length > 0) {
			const id = `d${next()}`;
			d.family = deleteVersion(d.family, pick(d.family.versions), chance(0.5) ? "delete-nodes" : "preserve-graph", id, clock(d.kind));
			own.deletes.set(id, d);
		} else if (what === 6 && d.family.trash.length > 0) d.family = restoreVersion(d.family, pick(d.family.trash).version, clock(d.kind));
	};
	const mergeOwn = (d: Device, made: SyncVersion): SyncFamily => {
		const all = { ...d.family, versions: [...d.family.versions, made] };
		return mergeFamily(L, all, { versions: [], deletes: [] }, { from: d.kind === "phone" ? "computer" : "phone", carrier: "none", now: NOW }, () => []).family;
	};
	const attack = (d: Device) => {
		const from = d.kind === "phone" ? "computer" : "phone";
		const name = pick([`bad ${from}`, `worse ${from}`]);
		const many = small ? 5 + below(15) : 2;
		const list = <T extends object>(make: (i: number) => T) => Array.from({ length: many }, (_, i): T & Mark => ({ ...make(i), ...(chance(0.4) ? { relayed: true as const } : {}) }));
		const known = [...d.family.versions, ...d.family.trash.map((entry) => entry.version)];
		const what = below(5);
		if (what === 0) world.takeFolders(d, { folders: list(() => folder(next(), 1 + below(5))), placements: [] }, name, from);
		else if (what === 1 && d.folders.folders.length > 0) world.takeFolders(d, { folders: [folder(Number.parseInt(pick(d.folders.folders).id.slice(-12), 16), below(20), "false")], placements: [] }, name, from);
		else if (what === 2) world.takeGraph(d, { nodes: list(() => node(next(), Array.from({ length: below(4) }, () => ""))), chains: [], coverage: [], checkpoints: [], notes: [] }, name, from);
		else if (what === 3) {
			const lies = list((i): WireDelete => ({ id: `r${next()}`, family: L, messageIds: [...new Set([...(known.length > 0 && chance(0.7) ? coreIdsOf(pick(known).messages) : []), `x${i}`])], mode: chance(0.5) ? "delete-nodes" : "preserve-graph", cancelled: chance(0.7) }));
			world.takeFamily(d, { versions: [], deletes: lies }, name, from);
		} else {
			const forks = list((i) => version([...base.messages, user(`f${next()}`)], { sideChats: list(() => thread(`s${next()}`, "a", [])), turns: list(() => turn(`u${next()}`, i % 2 ? "a" : "none")) }));
			world.takeFamily(d, { versions: forks, deletes: [] }, name, from);
		}
	};
	let step = 0;
	/** The items of the learner are here and have no mark, and they are in the body for another device. */
	const check = (when: string): string | null => {
		for (const [id, d] of own.folders) {
			const mine = d.folders.folders.find((f) => f.id === id);
			if (!mine || !isOwn(mine)) return `${when}: ${d.name} lost its folder`;
			if (!wireOrganization(d.folders).folders.some((f) => f.id === id && !f.relayed)) return `${when}: a folder of ${d.name} does not travel`;
		}
		for (const [hash, d] of own.nodes) {
			const has = (lines: GraphLines) => lines.nodes.some((line: Marked<GraphNode>) => isOwn(line) && !line.relayed && lineHash("nodes", line) === hash);
			if (!has(d.lines) || !has(wireGraph(d.lines, []))) return `${when}: ${d.name} lost its idea`;
		}
		for (const [id, d] of own.deletes) {
			const record = d.family.deletes.find((r) => r.id === id);
			if (!record || !isOwn(record) || !wireDeletes(d.family).some((r) => deleteKey(r) === deleteKey(record) && r.cancelled === record.cancelled)) return `${when}: ${d.name} lost its delete`;
		}
		for (const [id, d] of own.versions) {
			const has = (versions: SyncVersion[]) => versions.some((v) => v.messages.some((m) => m.id === id));
			if (!has([...d.family.versions, ...d.family.trash.map((entry) => entry.version)])) return `${when}: ${d.name} lost its lesson`;
			if (has(d.family.versions) && !has(versionsToSend(d.family))) return `${when}: a lesson of ${d.name} does not travel`;
		}
		return null;
	};
	for (; step < 40; step++) {
		if (chance(0.25)) learn(pick(devices));
		else if (chance(0.5)) attack(pick(devices));
		else world.sync(...(pick(pairs) as [Device, Device]));
		const problem = check(`step ${step}`);
		if (problem) return problem;
	}
	let transfers = 1;
	for (let round = 0; transfers > 0; round++) {
		if (round === 30) return "the syncs do not end";
		transfers = pairs.reduce((sum, [phone, computer]) => sum + world.sync(phone, computer), 0);
		const problem = check(`round ${round}`);
		if (problem) return problem;
	}
	// Each device that syncs with the device of the learner has the item, with the last change.
	for (const [id, d] of own.folders)
		for (const other of partners(d)) {
			const [mine, theirs] = [d, other].map((x) => x.folders.folders.find((f) => f.id === id));
			if (!theirs || theirs.change < mine!.change) return `a folder of ${d.name} is not on ${other.name}`;
		}
	for (const [hash, d] of own.nodes) for (const other of partners(d)) if (!other.lines.nodes.some((line) => lineHash("nodes", line) === hash)) return `an idea of ${d.name} is not on ${other.name}`;
	for (const [id, d] of own.versions) {
		const isLive = d.family.versions.some((v) => v.messages.some((m) => m.id === id));
		for (const other of partners(d)) if (isLive && ![...other.family.versions, ...other.family.trash.map((entry) => entry.version)].some((v) => v.messages.some((m) => m.id === id))) return `a lesson of ${d.name} is not on ${other.name}`;
	}
	for (const [id, d] of own.deletes) {
		const record = d.family.deletes.find((r) => r.id === id)!;
		for (const other of partners(d)) {
			if (!record.cancelled && other.family.versions.some((v) => isDeleted(coreIdsOf(v.messages), [record]))) return `a delete of ${d.name} does nothing on ${other.name}`;
			if (record.cancelled && other.family.deletes.some((r) => r.id === id && !r.cancelled)) return `a restore of ${d.name} is not on ${other.name}`;
		}
	}
	for (const [id, d] of own.chats) {
		const has = (x: Device) => [...x.family.versions, ...x.family.trash.map((entry) => entry.version)].some((v) => v.sideChats.some((t) => t.id === id));
		if (!has(d)) return `${d.name} lost its side chat`;
		const isLive = d.family.versions.some((v) => v.sideChats.some((t) => t.id === id));
		for (const other of partners(d)) if (isLive && !has(other)) return `a side chat of ${d.name} is not on ${other.name}`;
	}
	if (small) return null;
	if (world.over > 0) return "a run with large limits was over a limit";
	for (const [phone, computer] of pairs) if (familyHashes(phone) !== familyHashes(computer) || organizationHash(phone.folders) !== organizationHash(computer.folders)) return `${phone.name} and ${computer.name} are different`;
	return null;
}

describe("the limits with hostile devices", () => {
	it(`small lists: ${RUNS} random runs from the seed ${FIRST_SEED}`, () => {
		setLimits(true);
		for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS; seed++) assert.equal(run(seed, true), null, `seed ${seed}`);
	});
	it("large lists: nothing stays out, and all hashes agree", () => {
		setLimits(false);
		for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS; seed++) assert.equal(run(seed, false), null, `seed ${seed}`);
	});
});
