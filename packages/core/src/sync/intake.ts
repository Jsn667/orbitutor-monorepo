/**
 * Which parts of the received versions of a lesson this device takes (ADR 0005,
 * section 9). An update of a known version, side chat or usage line passes. Only
 * a new one counts. Pure functions.
 */
import type { SideChatMessage } from "../contracts/chat.ts";
import type { LhMessage } from "../native-messages.ts";
import { asOwn, Intake, isOwn, markOf, partsWithPlace, type Marked } from "./budget.ts";
import { BUDGETS } from "./limits.ts";
import type { SyncFamily, SyncVersion } from "./types.ts";
import { comparedOf, isStartOf, unionInOrder, unionThreads } from "./version.ts";

export interface Admitted {
	versions: SyncVersion[];
	/** The versions, side chats, messages of a side chat, usage lines and pictures that stayed out. */
	full: number;
}

export function admitted(family: SyncFamily, own: ReadonlyMap<string, LhMessage>, received: readonly SyncVersion[], carrier: string): Admitted {
	const mine = [...family.versions, ...family.trash.map((entry) => entry.version)];
	const intake = new Intake(() => mine, BUDGETS.versions, carrier);
	const tops = mine.map((version) => ({ ...comparedOf(version.messages), version }));
	const versions = received.flatMap((wire): SyncVersion[] => {
		const compared = comparedOf(wire.messages.map((m) => own.get(m.id) ?? m));
		const version = { ...wire, carrier };
		if (tops.some((top) => isStartOf(compared, top))) return [version];
		// Only the first version that continues a known one takes its place and its mark. Each other one is new.
		const continued = tops.filter((top) => isStartOf(top, compared));
		const known = continued.find((top) => isOwn(top.version)) ?? continued[0];
		if (!known) {
			if (!intake.take(wire)) return [];
			tops.push({ ...compared, version });
			return [version];
		}
		const next = { ...asOwn<SyncVersion>(version), ...markOf(known.version) };
		tops[tops.indexOf(known)] = { ...compared, version: next };
		return [next];
	});
	const items = new ItemIntake(mine, carrier);
	const taken = versions.map((version): SyncVersion => ({ ...version, ...items.of(version) }));
	return { versions: taken, full: intake.full + items.full };
}

/** The items of a version that are not lesson messages. All versions of the family count together. */
class ItemIntake {
	private readonly turns: Kind<SyncVersion["turns"][number]>;
	private readonly extractions: Kind<SyncVersion["extractions"][number]>;
	private readonly chats: Kind<SyncVersion["sideChats"][number]>;
	private readonly threads: Map<string, SyncVersion["sideChats"][number]>;
	private readonly pictures: Map<string, object>;
	private parts = 0;

	constructor(mine: readonly SyncVersion[], carrier: string) {
		this.turns = new Kind(mine.flatMap((v) => v.turns), (turn) => turn.id, new Intake(() => mine.flatMap((v) => v.turns), BUDGETS.usage, carrier), carrier);
		this.extractions = new Kind(mine.flatMap((v) => v.extractions), (run) => String(run.startedAt), new Intake(() => mine.flatMap((v) => v.extractions), BUDGETS.usage, carrier), carrier);
		this.threads = unionThreads(mine);
		this.chats = new Kind([...this.threads.values()], (thread) => thread.id, new Intake(() => this.threads.values(), BUDGETS.sideChats, carrier), carrier);
		this.pictures = new Map(mine.flatMap((v) => Object.entries(v.imageSnapshots ?? {})));
	}
	get full(): number {
		return this.turns.full + this.extractions.full + this.chats.full + this.parts;
	}
	of({ turns, extractions, sideChats, imageSnapshots }: SyncVersion): Partial<SyncVersion> {
		return {
			turns: this.turns.taken(turns),
			extractions: this.extractions.taken(extractions),
			sideChats: this.chats.taken(sideChats).map((thread) => ({ ...thread, messages: this.messages(thread) })),
			...(imageSnapshots ? { imageSnapshots: this.snapshots(imageSnapshots) } : {}),
		};
	}
	/** The messages of a side chat. In a chat that is here, the new ones need a place. */
	private messages(thread: SyncVersion["sideChats"][number]): SideChatMessage[] {
		const known = this.threads.get(thread.id);
		const ids = new Set(known?.messages.map((m) => m.id));
		const { items, cut } = known ? partsWithPlace(known.messages, thread.messages.filter((m) => !ids.has(m.id)), BUDGETS.thread) : { items: thread.messages, cut: 0 };
		this.parts += cut;
		const fresh = new Set(items);
		const messages = cut === 0 ? thread.messages : thread.messages.filter((m) => ids.has(m.id) || fresh.has(m));
		this.threads.set(thread.id, { ...(known ?? thread), messages: unionInOrder(known?.messages ?? [], messages, (m) => m.id) });
		return messages;
	}
	private snapshots(images: NonNullable<SyncVersion["imageSnapshots"]>): NonNullable<SyncVersion["imageSnapshots"]> {
		const fresh = Object.entries(images).filter(([id]) => !this.pictures.has(id));
		const { items, cut } = partsWithPlace([...this.pictures.values()], fresh, BUDGETS.snapshots);
		this.parts += cut;
		for (const [id, image] of items) this.pictures.set(id, image);
		return Object.fromEntries(Object.entries(images).filter(([id]) => this.pictures.has(id)));
	}
}

/** The items of one kind. A new one gets the mark of its device. */
class Kind<T extends object> {
	private readonly known: Set<string>;
	private readonly keyOf: (item: T) => string;
	private readonly intake: Intake;
	private readonly carrier: string;
	constructor(mine: readonly Marked<T>[], keyOf: (item: T) => string, intake: Intake, carrier: string) {
		this.known = new Set(mine.map(keyOf));
		this.keyOf = keyOf;
		this.intake = intake;
		this.carrier = carrier;
	}
	get full(): number {
		return this.intake.full;
	}
	taken(items: readonly Marked<T>[]): Marked<T>[] {
		return items
			.filter((item) => {
				const key = this.keyOf(item);
				if (!this.known.has(key) && !this.intake.take(item)) return false;
				this.known.add(key);
				return true;
			})
			.map((item) => ({ ...item, carrier: this.carrier }));
	}
}
