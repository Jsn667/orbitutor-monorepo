import { random } from "./random.mjs";

// ─── The first version of the ADR (b2dc2835), to show its two faults ─────────

export const first = {
	device: () => ({ lists: new Map(), deleted: new Map(), copyOf: new Map() }),
	remove(d, id) {
		d.deleted.set(id, new Set([...(d.deleted.get(id) ?? []), ...d.lists.get(id)]));
		d.lists.delete(id);
	},
	covers: (d, id, list) => d.deleted.has(id) && list.every((m) => d.deleted.get(id).has(m)),
	isStart: (a, b) => a.length <= b.length && a.every((m, i) => m === b[i]),
	/** The computer merges: its version keeps the id, the other one becomes a copy. */
	merge(d, id, list, original) {
		const mine = d.lists.get(id);
		if (!mine && first.covers(d, id, list)) return false;
		if (!mine || first.isStart(mine, list)) {
			d.lists.set(id, list);
			if (original) d.copyOf.set(id, original);
			return true;
		}
		if (first.isStart(list, mine)) return true;
		const own = list.find((m, i) => m !== mine[i]);
		return first.merge(d, `${id}~${own}`, list, original ?? id);
	},
	/** Conflict rule 7: a copy that is in another version goes, with a normal delete record. */
	dropCopies(d) {
		for (const [id, original] of d.copyOf) {
			const list = d.lists.get(id);
			if (!list) continue;
			const contained = [...d.lists].some(
				([other, longer]) =>
					other !== id &&
					(other === original || d.copyOf.get(other) === original) &&
					first.isStart(list, longer) &&
					(other === original || list.length < longer.length || other < id),
			);
			if (contained) first.remove(d, id);
		}
	},
	applyDeletes(from, to) {
		for (const id of from.deleted.keys())
			if (!from.lists.has(id) && to.lists.has(id) && first.covers(from, id, to.lists.get(id)))
				first.remove(to, id);
	},
	sync(phone, computer) {
		first.applyDeletes(phone, computer);
		first.applyDeletes(computer, phone);
		for (const [id, list] of [...phone.lists])
			if (!first.merge(computer, id, list, phone.copyOf.get(id))) first.remove(phone, id);
		first.dropCopies(computer);
		first.applyDeletes(computer, phone);
		for (const [id, list] of computer.lists) {
			phone.lists.set(id, list);
			if (computer.copyOf.has(id)) phone.copyOf.set(id, computer.copyOf.get(id));
		}
	},
	/** Finding 3: two computers and no delete by the learner. */
	twoComputers(seed) {
		const r = random(seed);
		const [phone, a, b] = [first.device(), first.device(), first.device()];
		a.lists.set("L", ["m0"]);
		for (let i = 1; i < 15; i++) {
			const d = r.pick([phone, a, b]);
			if (r.chance(0.5)) first.sync(phone, r.pick([a, b]));
			else if (d.lists.size > 0) {
				const id = r.pick([...d.lists.keys()]);
				d.lists.set(id, [...d.lists.get(id), `m${i}`]);
			}
		}
		const state = () => JSON.stringify([phone, a, b].map((d) => [...d.lists].sort()));
		const round = () => [a, b].map((d) => (first.sync(phone, d), state()));
		for (let i = 0; i < 20; i++) round();
		const [one, two] = round();
		if (one !== two) return "a lesson changes in each sync";
		const [x, y, z] = JSON.parse(two).map((d) => JSON.stringify(d));
		return x === y && y === z ? null : "the devices do not become equal";
	},
	/** Finding 2: a delete, a sync, and a restored backup of the computer. */
	restoredBackup(seed) {
		const r = random(seed);
		const [phone, computer] = [first.device(), first.device()];
		for (let i = 0; i < 4; i++) computer.lists.set(`L${i}`, [`m${i}`, `n${i}`]);
		first.sync(phone, computer);
		const backup = structuredClone(computer);
		const id = `L${r.below(4)}`;
		first.remove(r.pick([phone, computer]), id);
		first.sync(phone, computer);
		Object.assign(computer, backup);
		first.sync(phone, computer);
		return computer.lists.has(id) ? null : "a restored lesson is deleted again with no question";
	},
};
