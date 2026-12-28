/**
 * One rule for each limit of the sync (ADR 0005, section 9). Pure functions.
 *
 * - An item of the learner on this device never counts and never goes away. It
 *   travels first.
 * - An update of a known item always passes.
 * - The items of the other devices share the rest of each list that travels.
 * - A new item over the limit stays out. It stops no other item, and the result
 *   says how many items stayed out.
 *
 * Nothing goes away because of a limit. Thus the data of a device only grows, up
 * to the limit, and each sync comes to an end.
 */

/**
 * Where an item came from. A sync never changes the mark. An item that the
 * learner made or changed on this device has none.
 */
export interface Mark {
	/** The device that sent the item. It does not travel. */
	carrier?: string;
	/** The carrier got the item from another device. Only this part of the mark travels. */
	relayed?: true;
}
export type Marked<T> = T & Mark;

/** The largest list in one body. Each part is a limit of its own. */
export interface Budget {
	items: number;
	bytes?: number;
	/** The JSON values. */
	values?: number;
}

/** The cost of a full list. A cost is a part of it, so one number covers all limits. Each `items` divides it. */
const FULL = 100_000 * 2 ** 20;
/** What a device keeps from one other device: two lists that it made, and two lists that it passed on. */
const KEPT = 2 * FULL;

export const isOwn = ({ carrier }: Mark): boolean => carrier === undefined;

export const markOf = ({ carrier, relayed }: Mark): Mark => ({ ...(carrier === undefined ? {} : { carrier }), ...(relayed ? { relayed } : {}) });

/** The learner changed the item on this device. Now it is an item of the learner. */
export function asOwn<T extends object>(item: Marked<T>): T {
	const { carrier: _carrier, relayed: _relayed, ...rest } = item;
	return rest as unknown as T;
}

/** An item as it travels. A false `relayed` harms only the device that sends it. */
export function onWire<T extends object>(item: Marked<T>): T {
	const { carrier, relayed: _relayed, ...rest } = item;
	return (carrier === undefined ? rest : { ...rest, relayed: true }) as unknown as T;
}

function valuesIn(value: unknown): number {
	if (typeof value !== "object" || value === null) return 1;
	let count = 1;
	for (const item of Array.isArray(value) ? value : Object.values(value)) count += valuesIn(item);
	return count;
}
/** The fields that only this device has. The cost of an item is the same on each device, so all devices cut a list at the same place. */
const LOCAL = { carrier: undefined, relayed: undefined, sendBack: undefined, heldIds: undefined, applied: undefined, importPath: undefined };
/** The bytes in a body, or a little more: a comma, and the mark. */
function bytesIn(item: object): number {
	const json = JSON.stringify(item);
	return (/[^\u0000-\u007f]/.test(json) ? json.length * 3 : json.length) + 20;
}
/** The costs of the objects in memory. No code changes an item in place, as for the hashes of the lines. */
const costs = new WeakMap<Budget, WeakMap<object, number>>();
/** The part of a full list that the item needs: its count, its bytes or its values, whatever is largest. */
export function costOf(item: object, budget: Budget): number {
	let known = costs.get(budget);
	if (!known) costs.set(budget, (known = new WeakMap()));
	let cost = known.get(item);
	if (cost !== undefined) return cost;
	const { items, bytes, values } = budget;
	const wire = bytes === undefined && values === undefined ? item : { ...item, ...LOCAL };
	const part = (size: number, limit: number) => Math.ceil((size / limit) * FULL);
	cost = Math.max(Math.floor(FULL / items), bytes === undefined ? 0 : part(bytesIn(wire), bytes), values === undefined ? 0 : part(valuesIn(wire), values));
	known.set(item, cost);
	return cost;
}

/** The items of one device that it made, and the ones that it passed on, count alone. */
const groupOf = ({ carrier, relayed }: Mark): string => `${relayed ? "relayed" : "made"} ${carrier}`;

export interface Cut<T> {
	/** In their old order. */
	items: T[];
	/** How many items have no place. */
	cut: number;
}

/**
 * The items that travel. First the items of the learner, and the ones that
 * `isFirst` selects. The other devices share the rest: a small list travels
 * complete, and a large one gets an equal part. The first items of a device
 * stay, so a later item changes nothing that travels already.
 */
export function cutToBudget<T extends object>(items: readonly Marked<T>[], budget: Budget, isFirst: (item: Marked<T>) => boolean = () => false): Cut<Marked<T>> {
	const first = [...items.filter(isOwn), ...items.filter((item) => !isOwn(item) && isFirst(item))].slice(0, budget.items);
	const kept = new Set<object>(first);
	const groups = new Map<string, { item: object; cost: number }[]>();
	for (const item of items) {
		if (isOwn(item) || isFirst(item)) continue;
		const group = groups.get(groupOf(item)) ?? [];
		if (group.length === 0) groups.set(groupOf(item), group);
		group.push({ item, cost: costOf(item, budget) });
	}
	if (groups.size === 0) return { items: items.filter((item) => kept.has(item)), cut: items.length - kept.size };
	let left = Math.max(0, FULL - first.reduce((sum, item) => sum + costOf(item, budget), 0));
	const sizes = [...groups.values()].map((group) => ({ group, cost: group.reduce((sum, { cost }) => sum + cost, 0) })).sort((a, b) => a.cost - b.cost);
	for (const [i, { group }] of sizes.entries()) {
		let share = Math.floor(left / (sizes.length - i));
		for (const { item, cost } of group) {
			if (cost > share) break;
			kept.add(item);
			share -= cost;
			left -= cost;
		}
	}
	return { items: items.filter((item) => kept.has(item)), cut: items.length - kept.size };
}

/**
 * Says which new items of one device can stay here. Call it only for an item
 * that this device does not know. `stored` gives all items of this kind. The
 * check reads them only when a new item arrives.
 */
export class Intake {
	/** How many items stayed out. */
	full = 0;
	private used: Map<string, number> | null = null;
	private readonly stored: () => Iterable<Marked<object>>;
	private readonly budget: Budget;
	private readonly carrier: string;

	constructor(stored: () => Iterable<Marked<object>>, budget: Budget, carrier: string) {
		this.stored = stored;
		this.budget = budget;
		this.carrier = carrier;
	}

	/** Takes the item, or counts it as `full`. `mustHave` is for an item that has an effect here. */
	take(item: Marked<object>, mustHave: () => boolean = () => false): boolean {
		if (!this.hasPlace(item) && !mustHave()) {
			this.full++;
			return false;
		}
		this.add(item);
		return true;
	}
	hasPlace(item: Marked<object>): boolean {
		return this.sum(item) + costOf(item, this.budget) <= KEPT;
	}
	add(item: Marked<object>): void {
		this.used!.set(this.groupOf(item), this.sum(item) + costOf(item, this.budget));
	}

	/** An item from the parser has no carrier yet. */
	private readonly groupOf = ({ relayed }: Mark): string => groupOf({ carrier: this.carrier, relayed });
	private sum(item: Mark): number {
		if (!this.used) {
			this.used = new Map();
			for (const known of this.stored()) if (known.carrier === this.carrier) this.used.set(groupOf(known), (this.used.get(groupOf(known)) ?? 0) + costOf(known, this.budget));
		}
		return this.used.get(this.groupOf(item)) ?? 0;
	}
}

/**
 * The new parts of a known item, for example the messages of a side chat. They
 * have no mark. Thus the ones of other devices fill only one half of the item,
 * and the learner always has a place.
 */
export function partsWithPlace<T extends object>(known: readonly object[], more: readonly T[], budget: Budget): Cut<T> {
	if (more.length === 0) return { items: [], cut: 0 };
	let left = FULL / 2 - known.reduce<number>((sum, item) => sum + costOf(item, budget), 0);
	const items = more.filter((item) => {
		const cost = costOf(item, budget);
		if (cost > left) return false;
		left -= cost;
		return true;
	});
	return { items, cut: more.length - items.length };
}

/** The hashes of the two devices after a complete sync of one record. The phone saves them for each computer. */
export interface SettledHashes {
	mine: string;
	theirs: string;
}
/**
 * True when a record must travel. Two full devices can have different hashes for
 * ever. When nothing changed after the last complete sync, nothing travels.
 */
export const mustSync = (mine: string, theirs: string, saved: SettledHashes | null): boolean => mine !== theirs && (saved?.mine !== mine || saved.theirs !== theirs);
