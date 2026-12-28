// Fixed sequences for ADR 0005: the examples of the reviews, and the cases that random
// runs find too rarely. Each one gives null, or the promise that broke. The rules of the
// ADR must pass each one, and the named fault must fail it each time.

import {
	Cut,
	DAY,
	deleteVersion,
	familyOf,
	newDevice,
	rename,
	restart,
	restoreVersion,
	save,
	sync,
	TRASH_DAYS,
	update,
} from "./rules.mjs";

/** A small world with one phone P and two computers C and D. */
function start(rules) {
	let next = 0;
	const made = {};
	const w = {
		time: 1000,
		rules,
		p: newDevice("P", true),
		c: newDevice("C", false),
		d: newDevice("D", false),
		stopAt: 0, // stop a sync at this step; 0 is never
		message: (d) => ({ id: `n${next++}`, at: ++w.time, phone: d.phone }),
		now: (d) => w.time + d.clock,
		busy: () => false,
		during: () => {},
		cut: () => {
			if (w.stopAt > 0 && --w.stopAt === 0) throw new Cut();
		},
		sync: (computer = w.c) => sync(w.p, computer, rules, w),
		live: (d) => familyOf(d, "L").live,
		text: (d) => w.live(d).map((v) => v.messages.map((m) => m.id).join("")),
		make: (d, ...ids) =>
			save(d, "L", { live: [w.version(d, ids)], trash: [], deletes: new Map() }, rules),
		version: (d, ids) => ({
			// The same id is the same message on each device.
			messages: ids.map((id) => (made[id] ??= { id, at: ++w.time, phone: d.phone })),
			title: null,
		}),
		add: (d, id, at = 0) => {
			const family = familyOf(d, "L");
			const live = family.live.map((v, i) =>
				i === at ? { ...v, messages: [...v.messages, { id, at: ++w.time, phone: d.phone }] } : v,
			);
			update(d, "L", { ...family, live }, rules);
		},
		remove: (d, at = 0) => deleteVersion(d, "L", w.live(d)[at], `del${next++}`, rules),
		restore: (d) => {
			const entry = familyOf(d, "L").trash[0];
			if (entry) restoreVersion(d, "L", entry, w, rules);
		},
		name: (d, text, at = 0) => rename(d, "L", w.live(d)[at], text, w.now(d), rules),
		title: (d, at = 0) => w.live(d)[at]?.title?.text,
	};
	return w;
}
const expect = (ok, text) => (ok ? null : text);

export const SEQUENCES = {
	"restore, and the lesson continues on the computer": (rules) => {
		const w = start(rules);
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
	"a delete on both devices, then a restored computer": (rules) => {
		const w = start(rules);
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
	"a computer that deletes all lessons": (rules) => {
		const w = start(rules);
		w.make(w.p, "s", "a");
		w.sync();
		w.remove(w.c);
		w.sync();
		w.restore(w.p);
		w.sync();
		return expect(w.live(w.p).length === 1 && w.live(w.c).length === 1, "a lesson is lost");
	},
	"a computer sends false text for the same messages": (rules) => {
		const w = start(rules);
		w.make(w.p, "s", "a");
		w.sync();
		falsify(w.c);
		w.sync();
		return expect(!isFalse(w.p), "a message is lost");
	},
	"a computer deletes a lesson and sends a longer false one": (rules) => {
		const w = start(rules);
		w.make(w.p, "s", "a");
		w.sync();
		const ids = new Set(["s", "a"]);
		falsify(w.c);
		w.add(w.c, "x");
		familyOf(w.c, "L").deletes.set("false", { ids, cancelled: false });
		w.sync();
		return expect(!isFalse(w.p), "a message is lost");
	},
	"a computer sends two contents for one message": (rules) => {
		const w = start(rules);
		w.make(w.c, "s", "a");
		const other = w.version(w.c, ["s", "b"]);
		other.messages[0] = { ...other.messages[0], text: "false" };
		familyOf(w.c, "L").live.push(other);
		w.sync();
		const texts = new Set(w.live(w.p).map((v) => v.messages[0].text));
		return expect(w.live(w.p).length === 2 && texts.size === 1, "one message has two contents");
	},
	"a device changes a known delete record": (rules) => {
		const w = start(rules);
		w.make(w.c, "s");
		w.sync();
		w.remove(w.p);
		w.add(w.c, "b");
		w.sync();
		for (const event of familyOf(w.p, "L").deletes.values()) event.ids = new Set(["s", "b"]);
		w.sync();
		return expect(w.live(w.c).length === 1, "a lesson is in the Trash with no delete");
	},
	"the learner does not open the app for a long time": (rules) => {
		const w = start(rules);
		w.make(w.p, "s", "a");
		w.sync();
		w.remove(w.p);
		w.sync();
		for (let day = 0; day < 10 * TRASH_DAYS; day++) passDay(w.c, rules);
		return expect(familyOf(w.c, "L").trash.length === 1, "the Trash is empty before the notice");
	},
	"a phone was used alone, with many new names": (rules) => {
		const w = start(rules);
		w.make(w.p, "s");
		w.sync();
		for (let i = 0; i < 12; i++) w.name(w.p, `name ${i}`);
		w.sync();
		return expect(w.title(w.c) === "name 11", "a new name is lost");
	},
	"a new name after a restored backup": (rules) => {
		const w = start(rules);
		w.make(w.c, "s");
		const backup = structuredClone(w.c);
		for (let i = 0; i < 5; i++) w.name(w.c, `old ${i}`);
		w.sync();
		Object.assign(w.c, backup);
		w.time += 100;
		w.name(w.c, "new");
		w.sync();
		return expect(w.title(w.p) === "new", "a new name is lost");
	},
	"a hostile phone sends the largest number": (rules) => {
		const w = start(rules);
		w.make(w.p, "s");
		w.sync();
		// The hostile phone has the same lesson. It sends to the computer only.
		const hostile = structuredClone(w.p);
		hostile.clock = Number.MAX_SAFE_INTEGER;
		const change = Number.MAX_SAFE_INTEGER;
		familyOf(hostile, "L").live[0].title = { change, phone: true, text: "false" };
		sync(hostile, w.c, rules, w);
		w.time += 2 * DAY;
		w.name(w.c, "real 1");
		w.sync();
		w.time += 1;
		w.name(w.p, "real 2");
		w.sync();
		return expect(w.title(w.c) === "real 2", "a new name is lost");
	},
	"the computer's version of a conflict is deleted": (rules) => {
		const w = start(rules);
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
		return expect(
			w.live(w.c).length === 1 &&
				w.title(w.c) === "my phone version" &&
				w.title(w.p) === "my phone version",
			"a version has the name of another version",
		);
	},
	"a crash after each file of a family": (rules) => {
		for (let stop = 1; stop < 40; stop++) {
			const w = start(rules);
			// The file "L~x" first has [s x p]. The version [s x q] of the other computer takes
			// this file, and [s x p] goes to "L~p".
			w.make(w.p, "s", "x", "p");
			w.make(w.c, "s", "y");
			w.sync();
			w.make(w.d, "s", "x", "q");
			w.sync(w.d);
			const before = messagesOf(w.c);
			w.stopAt = stop;
			let stopped = false;
			try {
				w.sync();
			} catch (error) {
				if (!(error instanceof Cut)) throw error;
				stopped = true;
			}
			w.stopAt = 0;
			restart(w.c, rules);
			for (const id of before) if (!messagesOf(w.c).has(id)) return "a message is lost";
			if (!stopped) break;
		}
		return null;
	},
};
const messagesOf = (d) =>
	new Set(
		[...d.lessons.values()]
			.flatMap((f) => [...f.live, ...f.trash.map((e) => e.version)])
			.flatMap((v) => v.messages.map((m) => m.id)),
	);

/** One day of use. Only days after the notice count. */
export function passDay(d, rules) {
	for (const [root, family] of d.lessons) {
		if (family.trash.length === 0) continue;
		const trash = family.trash
			.map((e) => (e.left === null ? e : { ...e, left: e.left - 1 }))
			.filter((e) => e.left !== 0);
		save(d, root, { ...family, trash }, rules);
	}
}

/** A hostile device changes the text and keeps the ids. */
function falsify(d) {
	const family = familyOf(d, "L");
	const live = family.live.map((v) => ({
		...v,
		messages: v.messages.map((m) => ({ ...m, text: "false" })),
	}));
	d.lessons.set("L", { ...family, live });
}
/** The device does not have the true text of "a" anymore, in a lesson or in the Trash. */
const isFalse = (d) => {
	const { live, trash } = familyOf(d, "L");
	const versions = [...live, ...trash.map((e) => e.version)];
	return !versions.some((v) => v.messages.some((m) => m.id === "a" && m.text !== "false"));
};
