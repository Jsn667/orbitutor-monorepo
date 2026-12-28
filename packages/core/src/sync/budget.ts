/**
 * One rule for each limit of the sync (ADR 0005, section 9). Pure functions.
 *
 * With any input from any device, these are always true:
 *
 * 1. What a device sends passes the parser of each other device. The sum of the
 *    costs of a list is at most one full list, with no exception.
 * 2. A request never changes or removes an item of the learner or its mark. An
 *    item of the learner travels before the items of the other devices.
 * 3. No device can use more than its share. The cost of an item never changes
 *    after its arrival, so an update cannot fill the share of another device.
 * 4. An update of a known item passes.
 * 5. The transfers end. When two devices stay different, `full` or `leftOut`
 *    says so, and the learner sees it.
 *
 * A new item over the limit stays out and stops no other item. Nothing goes
 * away because of a limit. `sync-budget-model.test.ts` checks these rules.
 */
import { SYNC_LIMITS } from "./limits.ts";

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

/** The size of a value in a body. */
export interface Size {
	bytes: number;
	values: number;
	/** The characters of the longest text. */
	text: number;
}
/** The bytes, or a little more: a comma, and the mark. */
export function sizeOf(value: unknown): Size {
	const size: Size = { bytes: 40, values: 0, text: 0 };
	const see = (item: unknown): void => {
		size.values++;
		if (typeof item === "string") size.text = Math.max(size.text, item.length);
		else if (typeof item === "object" && item !== null) for (const part of Array.isArray(item) ? item : Object.values(item)) see(part);
	};
	see(value);
	const json = JSON.stringify(value);
	size.bytes += /[^\u0000-\u007f]/.test(json) ? json.length * 3 : json.length;
	return size;
}
/**
 * These fields are not in the cost. Only this device has the first ones, and the
 * messages of a side chat are items of their own. Thus the cost is the same on each device, and it never changes.
 */
const LOCAL = { carrier: undefined, relayed: undefined, sendBack: undefined, heldIds: undefined, applied: undefined, messages: undefined };
/** The costs of the objects in memory. No code changes an item in place, as for the hashes of the lines. */
const costs = new WeakMap<Budget, WeakMap<object, number>>();
/**
 * The part of a full list that the item needs: its count, its bytes or its
 * values, whatever is largest. An item with a text that the parser refuses has no place in any list.
 */
export function costOf(item: object, budget: Budget): number {
	let known = costs.get(budget);
	if (!known) costs.set(budget, (known = new WeakMap()));
	let cost = known.get(item);
	if (cost !== undefined) return cost;
	const { items, bytes, values } = budget;
	cost = Math.floor(FULL / items);
	if (bytes !== undefined || values !== undefined) {
		const size = sizeOf({ ...item, ...LOCAL });
		const part = (count: number, limit = Number.POSITIVE_INFINITY) => Math.ceil((count / limit) * FULL);
		cost = size.text > SYNC_LIMITS.textChars ? Number.POSITIVE_INFINITY : Math.max(cost, part(size.bytes, bytes), part(size.values, values));
	}
	known.set(item, cost);
	return cost;
}
/** True when one item alone is not larger than the budget. */
export const fits = (item: object, budget: Budget): boolean => costOf(item, budget) <= FULL;

/** The items of one device that it made, and the ones that it passed on, count alone. */
const groupOf = ({ carrier, relayed }: Mark): string => `${relayed ? "relayed" : "made"} ${carrier}`;

export interface Cut<T> {
	/** In their old order. */
	items: T[];
	/** How many items have no place. */
	cut: number;
}

/**
 * The items that travel. First the items of the learner, then the ones that
 * `isFirst` selects, then the others. In each of these two groups the devices
 * share the place that is left: a small list travels complete, and a large one
 * gets an equal part. The first items of a device stay, so a later item changes
 * nothing that travels already.
 */
export function cutToBudget<T extends object>(items: readonly Marked<T>[], budget: Budget, isFirst: (item: Marked<T>) => boolean = () => false): Cut<Marked<T>> {
	const kept = new Set<object>();
	let left = FULL;
	const take = (item: object, share: number): number => {
		const cost = costOf(item, budget);
		if (cost > share) return 0;
		kept.add(item);
		left -= cost;
		return cost;
	};
	for (const item of items) if (isOwn(item)) take(item, left);
	const others = items.filter((item) => !isOwn(item));
	for (const first of [true, false]) {
		const groups = new Map<string, object[]>();
		for (const item of others) if (isFirst(item) === first) {
			const group = groups.get(groupOf(item));
			if (group) group.push(item);
			else groups.set(groupOf(item), [item]);
		}
		const sizes = [...groups.values()].map((group) => ({ group, cost: group.reduce((sum, item) => sum + costOf(item, budget), 0) })).sort((a, b) => a.cost - b.cost);
		for (const [i, { group }] of sizes.entries()) {
			let share = Math.floor(left / (sizes.length - i));
			for (const item of group) {
				const cost = take(item, share);
				if (cost === 0) break;
				share -= cost;
			}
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

	/** Takes the item, or counts it as `full`. An item with an effect on this device (`mustHave`) has two more lists. */
	take(item: Marked<object>, mustHave: () => boolean = () => false): boolean {
		if (!this.hasPlace(item) && !(this.hasPlace(item, 2 * KEPT) && mustHave())) {
			this.full++;
			return false;
		}
		this.add(item);
		return true;
	}
	hasPlace(item: Marked<object>, limit = KEPT): boolean {
		return this.sum(item) + costOf(item, this.budget) <= limit;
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
