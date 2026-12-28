/**
 * The fixed sequences of the model of ADR 0005, with the real functions. Each
 * one gives null, or the promise that broke.
 */
import type { LhMessage } from "@orbitutor/core/native-messages";
import { newFamily } from "@orbitutor/core/sync/lesson";
import type { SyncVersion } from "@orbitutor/core/sync/types";
import { Cut, DAY, newDevice, TRASH_DAYS, World, type Device, type Faults } from "./sync-world.ts";

/** One phone P and two computers C and D, with one lesson. */
class Small {
	readonly world: World;
	readonly p = newDevice("P", "phone");
	readonly c = newDevice("C", "computer");
	readonly d = newDevice("D", "computer");
	private readonly made = new Map<string, LhMessage>();
	private deletes = 0;
	constructor(faults: Faults) {
		this.world = new World(faults);
	}
	sync = (computer = this.c) => this.world.sync(this.p, computer);
	family = (d: Device) => this.world.family(d, "L");
	live = (d: Device) => this.family(d).versions;
	trash = (d: Device) => this.family(d).trash;
	version(d: Device, ids: string[]): SyncVersion {
		// The same id is the same message on each device.
		const messages = ids.map((id) => {
			if (!this.made.has(id)) this.made.set(id, this.world.say(d, id));
			return this.made.get(id)!;
		});
		return this.world.version(d, messages);
	}
	make = (d: Device, ...ids: string[]) => this.world.save(d, newFamily("L", [this.version(d, ids)]));
	add(d: Device, id: string, at = 0): void {
		const versions = this.live(d).map((v, i) => (i === at ? { ...v, messages: [...v.messages, this.world.say(d, id)] } : v));
		this.world.update(d, { ...this.family(d), versions });
	}
	remove = (d: Device, at = 0) => this.world.delete(d, "L", this.live(d)[at]!, `del${this.deletes++}`);
	restore(d: Device): void {
		const entry = this.trash(d)[0];
		if (entry) this.world.restore(d, "L", entry);
	}
	name = (d: Device, text: string, at = 0) => this.world.rename(d, "L", this.live(d)[at]!, text);
	title = (d: Device, at = 0) => this.live(d)[at]?.name.value;
	/** A hostile device changes the text and keeps the ids. */
	falsify(d: Device): void {
		const versions = this.live(d).map((v) => ({ ...v, messages: v.messages.map((m) => ({ ...m, content: "false" }) as LhMessage) }));
		d.lessons.set("L", { ...this.family(d), versions });
	}
	/** The device has the text of the message, in a lesson or in the Trash. */
	has = (d: Device, id: string) =>
		[...this.live(d), ...this.trash(d).map((e) => e.version)].some((v) => v.messages.some((m) => m.id === id && (m as { content: unknown }).content !== "false"));
}
const expect = (ok: boolean, text: string) => (ok ? null : text);

export const SEQUENCES: Record<string, (faults: Faults) => string | null> = {
	"restore, and the lesson continues on the computer": (faults) => {
		const w = new Small(faults);
		w.make(w.c, "s", "a");
		w.sync();
		const backup = structuredClone(w.c);
		w.remove(w.p);
		w.add(w.c, "b");
		Object.assign(w.c, backup);
		w.sync(); // the restored lesson [s a] goes to the Trash of the computer
		w.restore(w.c);
		w.make(w.d, "s", "a", "b"); // the other computer still has the longer lesson
		w.sync();
		w.sync(w.d);
		w.sync();
		return expect(w.live(w.c).length === 1, "a lesson is there two times");
	},
	"a delete on both devices, then a restored computer": (faults) => {
		const w = new Small(faults);
		w.make(w.c, "s", "a");
		w.sync();
		const backup = structuredClone(w.c);
		w.remove(w.p);
		w.remove(w.c);
		Object.assign(w.c, backup);
		w.sync();
		w.restore(w.c);
		w.sync();
		return expect(w.live(w.c).length === 1 && w.live(w.p).length === 1, "a lesson is lost");
	},
	"a computer that deletes all lessons": (faults) => {
		const w = new Small(faults);
		w.make(w.p, "s", "a");
		w.sync();
		w.remove(w.c);
		w.sync();
		w.restore(w.p);
		w.sync();
		return expect(w.live(w.p).length === 1 && w.live(w.c).length === 1, "a lesson is lost");
	},
	"a computer sends false text for the same messages": (faults) => {
		const w = new Small(faults);
		w.make(w.p, "s", "a");
		w.sync();
		w.falsify(w.c);
		w.add(w.c, "x"); // the family hash has no texts, so the devices need a change to send the lesson
		w.sync();
		return expect(w.has(w.p, "a"), "a message is lost");
	},
	"a computer deletes a lesson and sends a longer false one": (faults) => {
		const w = new Small(faults);
		w.make(w.p, "s", "a");
		w.sync();
		w.falsify(w.c);
		w.add(w.c, "x");
		const record = { id: "false", family: "L", messageIds: ["s", "a"], mode: "delete-nodes" as const, cancelled: false, held: true };
		w.c.lessons.set("L", { ...w.family(w.c), deletes: [record] });
		w.sync();
		return expect(w.has(w.p, "a"), "a message is lost");
	},
	"a computer sends two contents for one message": (faults) => {
		const w = new Small(faults);
		w.make(w.c, "s", "a");
		const other = w.version(w.c, ["s", "b"]);
		other.messages[0] = { ...other.messages[0], content: "false" } as LhMessage;
		w.c.lessons.set("L", { ...w.family(w.c), versions: [...w.live(w.c), other] });
		w.sync();
		const texts = new Set(w.live(w.p).map((v) => (v.messages[0] as { content: unknown }).content));
		return expect(w.live(w.p).length === 2 && texts.size === 1, "one message has two contents");
	},
	"a device changes a known delete record": (faults) => {
		const w = new Small(faults);
		w.make(w.c, "s");
		w.sync();
		w.remove(w.p);
		w.add(w.c, "b");
		w.sync();
		const family = w.family(w.p);
		w.p.lessons.set("L", { ...family, deletes: family.deletes.map((r) => ({ ...r, messageIds: ["s", "b"] })) });
		w.add(w.p, "c");
		w.p.lessons.set("L", { ...w.family(w.p), versions: w.live(w.p).map((v) => ({ ...v, messages: v.messages.filter((m) => m.id !== "b") })) });
		w.sync();
		return expect(w.live(w.c).some((v) => v.messages.some((m) => m.id === "b")), "a lesson is in the Trash with no delete");
	},
	"the learner does not open the app for a long time": (faults) => {
		const w = new Small(faults);
		w.make(w.p, "s", "a");
		w.sync();
		w.remove(w.p);
		w.sync();
		for (let day = 0; day < 10 * TRASH_DAYS; day++) w.world.passDay(w.c);
		return expect(w.trash(w.c).length === 1, "the Trash is empty before the notice");
	},
	"a phone was used alone, with many new names": (faults) => {
		const w = new Small(faults);
		w.make(w.p, "s");
		w.sync();
		for (let i = 0; i < 12; i++) w.name(w.p, `name ${i}`);
		w.sync();
		return expect(w.title(w.c) === "name 11", "a new name is lost");
	},
	"a new name after a restored backup": (faults) => {
		const w = new Small(faults);
		w.make(w.c, "s");
		const backup = structuredClone(w.c);
		for (let i = 0; i < 5; i++) w.name(w.c, `old ${i}`);
		w.sync();
		Object.assign(w.c, backup);
		w.world.time += 100;
		w.name(w.c, "new");
		w.sync();
		return expect(w.title(w.p) === "new", "a new name is lost");
	},
	"a hostile phone sends the largest number": (faults) => {
		const w = new Small(faults);
		w.make(w.p, "s");
		w.sync();
		// The hostile phone has the same lesson. Its clock agrees with its number.
		const hostile = structuredClone(w.p);
		hostile.clock = Number.MAX_SAFE_INTEGER;
		const name = { value: "false", change: Number.MAX_SAFE_INTEGER, by: "phone" as const };
		hostile.lessons.set("L", { ...w.family(hostile), versions: w.live(hostile).map((v) => ({ ...v, name })) });
		w.world.sync(hostile, w.c);
		w.world.time += 2 * DAY;
		w.name(w.c, "real 1");
		w.sync();
		w.world.time += 1;
		w.name(w.p, "real 2");
		w.sync();
		return expect(w.title(w.c) === "real 2", "a new name is lost");
	},
	"the computer's version of a conflict is deleted": (faults) => {
		const w = new Small(faults);
		w.make(w.c, "s");
		w.name(w.c, "old");
		w.sync();
		w.add(w.p, "p");
		w.add(w.c, "c");
		w.sync();
		w.name(w.p, "my phone version", 1);
		w.sync();
		w.name(w.c, "my computer version");
		w.sync();
		w.remove(w.c, 0);
		w.sync();
		const right = w.live(w.c).length === 1 && w.title(w.c) === "my phone version" && w.title(w.p) === "my phone version";
		return expect(right, "a version has the name of another version");
	},
	"a crash after each file of a family": (faults) => {
		for (let stop = 1; stop < 40; stop++) {
			const w = new Small(faults);
			// The copy file first has [s x p]. The version [s x q] of the other computer takes
			// this file, and [s x p] goes to a new one.
			w.make(w.p, "s", "x", "p");
			w.make(w.c, "s", "y");
			w.sync();
			w.make(w.d, "s", "x", "q");
			w.sync(w.d);
			const before = idsOf(w.c);
			let left = stop;
			let stopped = false;
			w.world.hooks.cut = () => {
				if (--left === 0) throw new Cut();
			};
			try {
				w.sync();
			} catch (error) {
				if (!(error instanceof Cut)) throw error;
				stopped = true;
			}
			w.world.hooks.cut = () => {};
			w.world.restart(w.c);
			const after = idsOf(w.c);
			for (const id of before) if (!after.has(id)) return "a message is lost";
			if (!stopped) return expect(stop > 5, "the sequence did not stop the sync");
		}
		return null;
	},
};
const idsOf = (d: Device): Set<string> =>
	new Set([...d.lessons.values()].flatMap((f) => [...f.versions, ...f.trash.map((e) => e.version)]).flatMap((v) => v.messages.map((m) => m.id)));
