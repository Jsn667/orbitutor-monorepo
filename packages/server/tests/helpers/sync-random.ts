/**
 * The random world of the model of ADR 0005, with the real functions. It adds
 * side chats, usage lines and summaries, which the model does not have.
 */
import type { LhMessage } from "@orbitutor/core/native-messages";
import { isDeleted } from "@orbitutor/core/sync/deletes";
import { familyHash, nameHash, newFamily, recordsOf } from "@orbitutor/core/sync/lesson";
import type { SyncFamily, SyncVersion } from "@orbitutor/core/sync/types";
import { coreIdsOf } from "@orbitutor/core/sync/version";
import { Cut, hasRecord, messagesOf, newDevice, realMessages, results, reviewsOf, World, type Device, type Faults } from "./sync-world.ts";

/** A small generator with a seed (mulberry32), so each failure can run again. */
export function random(seed: number) {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const below = (n: number) => Math.floor(next() * n);
	return { below, chance: (p: number) => next() < p, pick: <T>(list: readonly T[]): T => list[below(list.length)]! };
}

/** Of 100 events: writes to 40, deletes to 48, and so on. The others are syncs. */
const EVENTS = [
	["write", 40, 16],
	["remove", 48, 28],
	["rename", 55, 33],
	["backup", 58, 42],
	["restoreBackup", 61, 52],
	["restoreLesson", 66, 58],
	["notice", 69, 61],
	["day", 72, 63],
	["mirror", 74, 64],
	["clock", 76, 65],
	["hostile", 78, 68],
] as const;

export interface Shape {
	phones: number;
	computers: number;
	steps: number;
	manyBackups?: boolean;
}
export const SHAPES: readonly Shape[] = [
	{ phones: 1, computers: 2, steps: 40 },
	{ phones: 1, computers: 1, steps: 30 },
	{ phones: 2, computers: 2, steps: 60 },
	{ phones: 1, computers: 1, steps: 40, manyBackups: true },
];

const OUTCOMES = ["movedOn", "solvedWithHints", "solved"];
const startsWith = (list: readonly LhMessage[], start: readonly LhMessage[]) => start.length <= list.length && start.every((m, i) => m.id === list[i]!.id);

/** One random run. It gives null, or the name of the promise that broke. */
export function randomRun(seed: number, faults: Faults = {}, shape: Shape = SHAPES[seed % SHAPES.length]!): string | null {
	const r = random(seed);
	const w = new World(faults);
	const phones = Array.from({ length: shape.phones }, (_, i) => newDevice(`phone${i}`, "phone"));
	const computers = Array.from({ length: shape.computers }, (_, i) => newDevice(`computer${i}`, "computer"));
	const devices = [...phones, ...computers];
	const backups = new Map<string, Device>();
	const practiced = new Set<string>(); // "root step" of each practice session with a result
	const deletes = new Map<string, { root: string; messageIds: string[] }>(); // what the learner deleted
	const names: { messages: LhMessage[]; text: string }[] = []; // the names that the learner gave
	const restores: { root: string; messages: LhMessage[]; known: Set<string> }[] = [];
	let anyBackup = false;
	let practiceDeleted = false;
	let quiet = false;
	w.time = 0;

	/** Some times are missing, and some are a little wrong. */
	const say = (d: Device) => {
		const at = r.chance(0.03) ? undefined : w.stamp(w.time + (r.chance(0.2) ? r.below(40) - 20 : 0));
		const said = w.say(d, w.id("m"), at);
		if (at === undefined) delete (said as { timestamp?: number }).timestamp;
		return said;
	};
	const nextMessages = (d: Device, root: string): LhMessage[] => {
		if (r.chance(0.15)) return [w.failed(d)];
		if (r.chance(0.05)) return [w.summary(d)];
		if (!root.startsWith("P") || r.chance(0.4)) return [say(d)];
		const step = `s${r.below(2)}`;
		practiced.add(`${root} ${step}`);
		return w.practiced(d, step, r.pick(OUTCOMES));
	};
	/** A side chat at an old message, or a new message in a side chat. */
	const sideChat = (version: SyncVersion): SyncVersion => {
		const message = { id: w.id("q"), role: "user" as const, text: "side", at: version.createdAt };
		const known = version.sideChats[0];
		if (known && r.chance(0.5)) return { ...version, sideChats: version.sideChats.map((t) => (t === known ? { ...t, messages: [...t.messages, message] } : t)) };
		const thread = { id: w.id("t"), anchor: { messageId: r.pick(version.messages).id, partId: "p", blockIndex: 0, blockText: "" }, messages: [message], open: true, createdAt: version.createdAt };
		return { ...version, sideChats: [...version.sideChats, thread] };
	};
	const live = (d: Device): SyncFamily | null => r.pick([...[...d.lessons.values()].filter((f) => f.versions.length > 0), null]);

	w.hooks = {
		cut: () => {
			if (!quiet && r.chance(0.03)) throw new Cut();
		},
		during: () => {
			if (!quiet && r.chance(0.1)) act.write(r.pick(devices));
		},
		busy: () => !quiet && r.chance(0.05),
	};
	const act = {
		write(d: Device) {
			const family = live(d);
			if (!family) {
				const root = w.id(r.chance(0.4) ? "P" : "L");
				return w.save(d, newFamily(root, [w.version(d, [say(d)], root.startsWith("P"))]));
			}
			const at = r.below(family.versions.length);
			const added = nextMessages(d, family.id);
			let version = family.versions[at]!;
			version = { ...version, messages: [...version.messages, ...added], turns: [...version.turns, { id: w.id("u"), messageId: added[0]!.id, at: version.createdAt, model: "test", steps: [] }] };
			if (r.chance(0.2)) version = sideChat(version);
			const versions = family.versions.with(at, version);
			// With this fault, a device keeps the ids of its versions until the next merge.
			if (faults.computerKeepsId) w.save(d, { ...family, versions });
			else w.update(d, { ...family, versions });
		},
		remove(d: Device) {
			const family = live(d);
			if (!family) return;
			const version = r.pick(family.versions);
			const id = w.id("d");
			deletes.set(id, { root: family.id, messageIds: version.messages.map((m) => m.id) });
			if (family.id.startsWith("P")) practiceDeleted = true;
			w.delete(d, family.id, version, id);
		},
		rename(d: Device) {
			const family = live(d);
			if (!family) return;
			const version = r.pick(family.versions);
			const text = w.id("name");
			names.push({ messages: realMessages(w, version.messages), text });
			w.rename(d, family.id, version, text);
		},
		backup() {
			const computer = r.pick(computers);
			backups.set(computer.name, structuredClone(computer));
		},
		restoreBackup() {
			const computer = r.pick(computers);
			const backup = backups.get(computer.name);
			if (!backup) return;
			Object.assign(computer, structuredClone(backup));
			anyBackup = true;
		},
		restoreLesson(d: Device) {
			const all = [...d.lessons.values()].flatMap((f) => f.trash.map((entry) => ({ f, entry })));
			if (all.length === 0) return;
			const { f, entry } = r.pick(all);
			restores.push({ root: f.id, messages: realMessages(w, entry.version.messages), known: new Set(f.deletes.map((x) => x.id)) });
			w.restore(d, f.id, entry);
		},
		notice: (d: Device) => w.notice(d),
		day: (d: Device) => {
			for (let day = 0; day < 10; day++) w.passDay(d);
		},
		clock(d: Device) {
			d.clock = r.pick([0, 0, 2, -2, 5000, -5000]);
		},
		/** The device sends false text for the same ids. Sometimes it also deletes the
		 *  version with a record and adds one message. */
		hostile(d: Device) {
			const family = live(d);
			if (!family) return;
			const at = r.below(family.versions.length);
			const text = w.id("false");
			const falsify = (v: SyncVersion): SyncVersion => ({ ...v, messages: v.messages.map((m) => (m.role === "user" ? { ...m, content: text } : m)) });
			let versions = family.versions.map(falsify);
			const records = [...family.deletes];
			if (r.chance(0.5)) {
				const id = w.id("d");
				const messageIds = coreIdsOf(versions[at]!.messages);
				deletes.set(id, { root: family.id, messageIds: versions[at]!.messages.map((m) => m.id) });
				records.push({ id, family: family.id, messageIds, mode: "delete-nodes", cancelled: false, held: true });
				versions = versions.with(at, { ...versions[at]!, messages: [...versions[at]!.messages, say(d)] });
				if (family.id.startsWith("P")) practiceDeleted = true;
			}
			w.update(d, { ...family, versions, trash: family.trash.map((e) => ({ ...e, version: falsify(e.version) })), deletes: records });
		},
		mirror() {
			if (!faults.mirrorWrites) return; // the mirror never writes a synced lesson
			const [phone, computer] = [r.pick(phones), r.pick(computers)];
			for (const family of [...phone.lessons.values()]) w.save(phone, { ...family, versions: w.family(computer, family.id).versions.slice(0, 1) });
		},
	};

	const wasDeleted = (root: string, version: SyncVersion) => [...deletes.values()].some((x) => x.root === root && hasRecord(x, realMessages(w, version.messages)));
	/** Nothing that a device had can go away in a sync. It is in a lesson or in the Trash. */
	const checked = (action: () => void, ...some: Device[]): string | null => {
		const before = some.map((d) => messagesOf(w, d));
		try {
			action();
		} catch (error) {
			if (!(error instanceof Cut)) throw error;
			for (const d of some) quietly(() => w.restart(d));
		}
		for (const [i, d] of some.entries()) {
			const after = messagesOf(w, d);
			for (const id of before[i]!) if (!after.has(id)) return "a message is lost";
			for (const f of d.lessons.values()) for (const e of f.trash) if (!wasDeleted(f.id, e.version)) return "a lesson is in the Trash with no delete";
		}
		return null;
	};
	const quietly = (action: () => void) => {
		const { cut } = w.hooks;
		w.hooks.cut = () => {};
		try {
			action();
		} finally {
			w.hooks.cut = cut;
		}
	};
	const syncPair = (phone: Device, computer: Device) => checked(() => w.sync(phone, computer), phone, computer);
	const countsTwice = (d: Device) => ["s0", "s1"].some((step) => reviewsOf(d, step) > [...practiced].filter((key) => key.endsWith(` ${step}`)).length);

	for (let i = 0; i < shape.steps; i++) {
		w.time++;
		const what = r.below(100);
		const event = EVENTS.find((e) => what < e[shape.manyBackups ? 2 : 1])?.[0];
		let broken: string | null = null;
		if (!event) broken = syncPair(r.pick(phones), r.pick(computers));
		else if (event === "mirror") broken = checked(act.mirror, ...phones);
		else {
			const d = r.pick(devices);
			if (event === "remove") broken = checked(() => act.remove(d), d);
			else quietly(() => act[event](d));
		}
		if (broken) return broken;
		if (devices.some(countsTwice)) return "a review counts twice";
	}

	quiet = true;
	w.time += 100;
	for (const d of devices) d.clock = 0;
	// Two rounds spread each version. The next ones only settle.
	for (let i = 0; i < 5; i++)
		for (const phone of phones)
			for (const computer of computers) {
				const broken = syncPair(phone, computer);
				if (broken) return broken;
			}
	const settled = stateOf(devices[0]!);
	if (devices.some((d) => stateOf(d) !== settled)) return "the devices do not become equal";
	for (const phone of phones)
		for (const computer of computers) {
			syncPair(phone, computer);
			if (devices.some((d) => stateOf(d) !== settled)) return "a lesson changes in each sync";
		}

	const [device] = devices as [Device]; // all lessons are equal now
	for (const family of device.lessons.values()) {
		// The check does not count a marker message, because the learner does not see it.
		const lists = family.versions.map((v) => realMessages(w, v.messages).filter((m) => !w.markers.has(m.id)));
		if (lists.some((a, i) => lists.some((b, k) => i !== k && startsWith(b, a)))) return "a lesson is there two times";
		if (new Set(recordsOf(family).map((x) => x.recordId)).size !== family.versions.length) return "two lessons have one id";
		for (const { messages, name } of family.versions) {
			const given = names.find((n) => n.text === name.value);
			if (given && !startsWith(realMessages(w, messages), given.messages)) return "a version has the name of another version";
		}
	}
	if (anyBackup) return null;
	// A restored lesson stays, if no other delete covers it. A backup can remove the restore.
	for (const { root, messages, known } of restores) {
		const later = [...deletes].some(([id, x]) => x.root === root && !known.has(id) && hasRecord(x, messages));
		if (!later && !w.family(device, root).versions.some((v) => startsWith(realMessages(w, v.messages), messages))) return "a restored lesson does not stay";
	}
	for (const f of device.lessons.values()) if (f.versions.some((v) => isDeleted(realMessages(w, v.messages).map((m) => m.id), f.deletes))) return "a deleted lesson comes back";
	if (!practiceDeleted && devices.some((d) => results(d) !== results(device))) return "the practice results are different";
	return null;
}

/** All that must be equal on the devices, with the hashes of the real code. */
function stateOf(d: Device): string {
	return JSON.stringify(
		[...d.lessons.values()]
			// A device can have no record for a family that it does not know.
			.filter((family) => family.versions.length > 0)
			.sort((a, b) => (a.id < b.id ? -1 : 1))
			.map((family) => [
				recordsOf(family).map((x) => [x.recordId, x.version.messages.filter((m) => m.role !== "custom").map((m) => m.id), x.version.name.value]),
				family.deletes.map((x) => [x.id, x.cancelled]).sort(),
				family.versions.map((v) => v.sideChats.map((t) => [t.id, t.messages.map((m) => m.id).sort()]).sort()),
				family.versions.map((v) => v.turns.map((t) => t.id).sort()),
				familyHash(family),
				nameHash(family),
			]),
	);
}
