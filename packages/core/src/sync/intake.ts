/**
 * Which parts of the received versions of a lesson this device takes (ADR 0005,
 * section 9). An update of a known version, side chat or usage line passes. Only
 * a new one counts. Pure functions.
 */
import type { LhMessage } from "../native-messages.ts";
import { asOwn, fits, Intake, isOwn, markOf, type Budget, type Marked } from "./budget.ts";
import { BUDGETS } from "./limits.ts";
import type { SyncFamily, SyncSideChat, SyncVersion } from "./types.ts";
import { comparedOf, isStartOf, unionThreads, type Compared } from "./version.ts";

type Snapshots = NonNullable<SyncVersion["imageSnapshots"]>;

export interface Admitted {
	versions: SyncVersion[];
	/** The versions, side chats, messages of a side chat, usage lines and pictures that stayed out. */
	full: number;
}

export function admitted(family: SyncFamily, own: ReadonlyMap<string, LhMessage>, received: readonly SyncVersion[], carrier: string): Admitted {
	const mine = [...family.versions, ...family.trash.map((entry) => entry.version)];
	const intake = new Intake(() => mine, BUDGETS.versions, carrier);
	/** The content of each message id, as in the merge: the first one wins. */
	const texts = new Map(own);
	let tooLarge = 0;
	const tops = mine.map((version) => ({ ...comparedOf(version.messages), version }));
	const versions = received.flatMap((wire): SyncVersion[] => {
		const messages = wire.messages.map((m) => texts.get(m.id) ?? m);
		// The parser saw only the texts of this version. With the texts of this device, it can be larger.
		if (messages.some((m, i) => m !== wire.messages[i]) && !fits({ list: messages, practiceSource: wire.practiceSource }, BUDGETS.lesson)) {
			tooLarge++;
			return [];
		}
		const version = taken(wire, comparedOf(messages));
		if (version) for (const m of messages) if (!texts.has(m.id)) texts.set(m.id, m);
		return version ? [version] : [];
	});
	/** The version with its mark, or null when it is new and has no place. */
	function taken(wire: SyncVersion, compared: Compared): SyncVersion | null {
		const marked = (known: SyncVersion): SyncVersion => ({ ...asOwn<SyncVersion>(wire), ...markOf(known) });
		const best = (list: typeof tops) => list.find((top) => isOwn(top.version)) ?? list[0];
		// It has nothing new, or only an entry of the app at its end. The mark of the known version stays.
		const same = best(tops.filter((top) => top.core === compared.core && isStartOf(compared, top))) ?? tops.find((top) => isStartOf(compared, top));
		if (same) return marked(same.version);
		// Only the first version that continues a known one takes its place and its mark. Each other one is new.
		const known = best(tops.filter((top) => isStartOf(top, compared)));
		if (!known && !intake.take(wire)) return null;
		const version = known ? marked(known.version) : { ...wire, carrier };
		if (known) tops[tops.indexOf(known)] = { ...compared, version };
		else tops.push({ ...compared, version });
		return version;
	}
	const items = new ItemIntake(mine, carrier);
	return { versions: versions.map((version): SyncVersion => ({ ...version, ...items.of(version) })), full: intake.full + tooLarge + items.full };
}

/** The items of a version that are not lesson messages. All versions of the family count together. */
class ItemIntake {
	private readonly turns: Kind<SyncVersion["turns"][number]>;
	private readonly extractions: Kind<SyncVersion["extractions"][number]>;
	private readonly chats: Kind<SyncSideChat>;
	private readonly messages: Kind<SyncSideChat["messages"][number]>;
	private readonly pictures: Kind<Snapshots[string]>;

	constructor(mine: readonly SyncVersion[], carrier: string) {
		const chats = [...unionThreads(mine).values()];
		this.turns = new Kind(mine.flatMap((v) => v.turns.map((turn) => [turn.id, turn])), BUDGETS.usage, carrier);
		this.extractions = new Kind(mine.flatMap((v) => v.extractions.map((run) => [String(run.startedAt), run])), BUDGETS.usage, carrier);
		this.chats = new Kind(chats.map((chat) => [chat.id, chat]), BUDGETS.sideChats, carrier);
		this.messages = new Kind(chats.flatMap((chat) => chat.messages.map((message) => [`${chat.id} ${message.id}`, message])), BUDGETS.sideMessages, carrier);
		this.pictures = new Kind(mine.flatMap((v) => Object.entries(v.imageSnapshots ?? {})), BUDGETS.pictures, carrier);
	}
	get full(): number {
		return [this.turns, this.extractions, this.chats, this.messages, this.pictures].reduce((sum, kind) => sum + kind.full, 0);
	}
	of({ turns, extractions, sideChats, imageSnapshots }: SyncVersion): Partial<SyncVersion> {
		return {
			turns: this.turns.taken(turns, (turn) => turn.id),
			extractions: this.extractions.taken(extractions, (run) => String(run.startedAt)),
			sideChats: this.chats.taken(sideChats, (chat) => chat.id).map((chat) => ({ ...chat, messages: this.messages.taken(chat.messages, (message) => `${chat.id} ${message.id}`) })),
			...(imageSnapshots ? { imageSnapshots: this.snapshots(imageSnapshots) } : {}),
		};
	}
	private snapshots(images: Snapshots): Snapshots {
		return Object.fromEntries(Object.entries(images).flatMap(([id, image]) => this.pictures.taken([image], () => id).map((taken) => [id, taken])));
	}
}

/** The items of one kind. A new one needs a place, and it gets the mark of its device. */
class Kind<T extends object> {
	private readonly known: Map<string, object>;
	private readonly intake: Intake;
	private readonly carrier: string;
	constructor(mine: readonly (readonly [string, Marked<T>])[], budget: Budget, carrier: string) {
		// The first one is the one that stays in the merge.
		this.known = new Map([...mine].reverse());
		this.intake = new Intake(() => this.known.values(), budget, carrier);
		this.carrier = carrier;
	}
	get full(): number {
		return this.intake.full;
	}
	taken(items: readonly Marked<T>[], keyOf: (item: Marked<T>) => string): Marked<T>[] {
		return items
			.filter((item) => {
				const key = keyOf(item);
				if (this.known.has(key)) return true;
				if (!this.intake.take(item)) return false;
				this.known.set(key, item);
				return true;
			})
			.map((item) => ({ ...item, carrier: this.carrier }));
	}
}
