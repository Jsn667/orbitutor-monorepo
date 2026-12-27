#!/usr/bin/env node
// The model of ADR 0005 (two-way sync). It is not app code. It runs fixed sequences
// and random sequences on some phones and computers, with stopped requests, crashes
// between two files, backups, deletes, the Trash, conflicts, names, wrong clocks and
// practice. It checks the promises of the ADR after each sync and at the end.
//
// Usage: node docs/adr/0005-sync-model/run.mjs [runs] [seconds] [first seed] [runs for a fault]
//   Each rule set in FAULTS must fail, or the model proves nothing. The rules
//   of the ADR must pass. The exit code is 1 when one of these is not true.
//
// `rules.mjs` has the rules of the ADR, `sequences.mjs` has the fixed sequences,
// `first-rules.mjs` has the first version of the lesson rules, and this file has the
// random world and the checks.

import { first } from "./first-rules.mjs";
import { random } from "./random.mjs";
import {
	core,
	covers,
	Cut,
	deleteVersion,
	familyOf,
	isDeleted,
	keyOf,
	newDevice,
	recordsOf,
	rename,
	restart,
	restoreVersion,
	save,
	startsWith,
	sync,
	TRASH_DAYS,
	update,
} from "./rules.mjs";
import { passDay, SEQUENCES } from "./sequences.mjs";

const RUNS = Number(process.argv[2] ?? 20000);
const SECONDS = Number(process.argv[3] ?? 240);
const FIRST_SEED = Number(process.argv[4] ?? 0);
const FAULT_RUNS = Number(process.argv[5] ?? 3000);

/** Each entry turns one rule of the ADR off, or back to an earlier version of the ADR.
 *  `sequence` is the fixed sequence that must fail each time. */
const FAULTS = {
	"the computer's version keeps the id": { rules: { computerKeepsId: true } },
	"a copy has its own practice results": { rules: { copyLedger: true } },
	"a failed reply counts as a message": { rules: { machineCounts: true } },
	"the longer version wins": { rules: { longerWins: true } },
	"the mirror writes synced lessons": { rules: { mirrorWrites: true } },
	"a delete ignores newer messages": { rules: { bluntDelete: true } },
	"no Trash: a delete from the other device is final": {
		rules: { noTrash: true },
		sequence: "a computer that deletes all lessons",
	},
	"the days of the Trash start before the notice": {
		rules: { noNotice: true },
		sequence: "the learner does not open the app for a long time",
	},
	"a restore adds a marker message (8aa9910f)": {
		rules: { markerMessage: true },
		sequence: "restore, and the lesson continues on the computer",
	},
	"a name belongs to a record id (8aa9910f)": {
		rules: { titleById: true },
		sequence: "the computer's version of a conflict is deleted",
	},
	"a number can be only a little higher (8aa9910f)": {
		rules: { numbers: "limit" },
		sequence: "a phone was used alone, with many new names",
	},
	"a number does not use the clock (8aa9910f)": {
		rules: { numbers: "counter" },
		sequence: "a new name after a restored backup",
	},
	"a device takes the content of the other one (777788fd)": {
		rules: { replaceContent: true },
		sequence: "a computer sends false text for the same messages",
	},
	"a longer false version replaces the Trash (777788fd)": {
		rules: { replaceContent: true },
		sequence: "a computer deletes a lesson and sends a longer false one",
	},
	"a known delete record can change (777788fd)": {
		rules: { replaceRecord: true },
		sequence: "a device changes a known delete record",
	},
	"a number has no maximum": {
		rules: { numbers: "open" },
		sequence: "a hostile phone sends the largest number",
	},
	"the files of a family have no common first file (8aa9910f)": {
		rules: { noJournal: true },
		sequence: "a crash after each file of a family",
	},
};

// ─── The random world and the checks ─────────────────────────────────────────

const state = (d) =>
	JSON.stringify(
		[...d.lessons]
			// A device can have no record for a family that it does not know.
			.filter(([, family]) => family.live.length > 0)
			.sort()
			.map(([root, { live, deletes }]) => [
				root,
				recordsOf(root, live).map((r) => [r.id, keyOf(r.version.messages), r.version.title?.text]),
				[...deletes].map(([id, event]) => [id, event.cancelled]).sort(),
			]),
	);
/** All messages with their text that a device has, in a lesson or in the Trash. */
const messagesOf = (d, rules) =>
	new Set(
		[...d.lessons.values()]
			.flatMap((f) => [...f.live, ...f.trash.map((e) => e.version)])
			.flatMap((v) => core(v.messages, rules))
			.map((m) => `${m.id} ${m.text ?? ""}`),
	);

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
];

/** One random run. Returns null, or the name of the promise that broke. */
function run(seed, rules, shape) {
	const r = random(seed);
	const phones = Array.from({ length: shape.phones }, (_, i) => newDevice(`phone${i}`, true));
	const computers = Array.from({ length: shape.computers }, (_, i) =>
		newDevice(`computer${i}`, false),
	);
	const devices = [...phones, ...computers];
	const strict = { ...rules, machineCounts: false };
	const backups = new Map();
	const practiced = new Set(); // "root step" of each practice session with a result
	const deletes = new Map(); // delete id -> { root, ids }: what the learner deleted
	const names = []; // { ids, text }: the names that the learner gave
	const restores = []; // { root, messages, known }: the lessons that the learner restored
	let time = 0;
	let next = 0;
	let anyBackup = false;
	let practiceDeleted = false;
	let quiet = false;

	const message = (d, extra = {}) => ({
		id: `m${next++}${r.below(1e6).toString(36)}`,
		at: r.chance(0.03) ? undefined : time + (r.chance(0.2) ? r.below(40) - 20 : 0),
		phone: d.phone,
		...extra,
	});
	const world = {
		cut: () => {
			if (!quiet && r.chance(0.03)) throw new Cut();
		},
		during: () => {
			if (!quiet && r.chance(0.1)) act.write(r.pick(devices));
		},
		busy: () => !quiet && r.chance(0.05),
		now: (d) => time + d.clock,
		message,
	};
	const nextMessage = (d, root) => {
		if (r.chance(0.15)) return message(d, { machine: true });
		if (!root.startsWith("P") || r.chance(0.4)) return message(d);
		const step = r.below(2);
		practiced.add(`${root} ${step}`);
		return message(d, { step, grade: r.below(3) });
	};
	const liveRoot = (d) =>
		r.pick([...[...d.lessons].filter(([, f]) => f.live.length > 0).map(([root]) => root), null]);
	const entries = (d) => [...d.lessons].flatMap(([root, f]) => f.trash.map((e) => [root, e]));
	const act = {
		write(d) {
			const root = liveRoot(d);
			if (root === null) {
				const version = { messages: [message(d)], title: null };
				const id = `${r.chance(0.4) ? "P" : "L"}${next++}`;
				return save(d, id, { live: [version], trash: [], deletes: new Map() }, rules);
			}
			const family = familyOf(d, root);
			const at = r.below(family.live.length);
			const version = family.live[at];
			const messages = [...version.messages, nextMessage(d, root)];
			const live = family.live.with(at, { ...version, messages });
			// With this fault, a device keeps the ids of its versions until the next merge.
			if (rules.computerKeepsId) save(d, root, { ...family, live }, rules);
			else update(d, root, { ...family, live }, rules);
		},
		remove(d) {
			const root = liveRoot(d);
			if (root === null) return;
			const version = r.pick(familyOf(d, root).live);
			const id = `d${next++}`;
			deletes.set(id, { root, ids: new Set(version.messages.map((m) => m.id)) });
			if (root.startsWith("P")) practiceDeleted = true;
			deleteVersion(d, root, version, id, rules);
		},
		rename(d) {
			const root = liveRoot(d);
			if (root === null) return;
			const version = r.pick(familyOf(d, root).live);
			const text = `name${next++}`;
			names.push({ messages: core(version.messages, strict), text });
			rename(d, root, version, text, world.now(d), rules);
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
		restoreLesson(d) {
			const all = entries(d);
			if (all.length === 0) return;
			const [root, entry] = r.pick(all);
			const { messages } = entry.version;
			restores.push({ root, messages, known: new Set(familyOf(d, root).deletes.keys()) });
			restoreVersion(d, root, entry, world, rules);
		},
		notice(d) {
			for (const [root, family] of d.lessons)
				if (family.trash.length > 0) {
					const trash = family.trash.map((e) => ({ ...e, left: e.left ?? TRASH_DAYS }));
					save(d, root, { ...family, trash }, rules);
				}
		},
		day: (d) => passDay(d, rules),
		clock(d) {
			d.clock = r.pick([0, 0, 2, -2, 5000, -5000]);
		},
		/** The device sends false text for the same ids. Sometimes it also deletes the
		 *  version with a record and adds one message. */
		hostile(d) {
			const root = liveRoot(d);
			if (root === null) return;
			const family = familyOf(d, root);
			const at = r.below(family.live.length);
			const text = `false${next++}`;
			const falsify = (v) => ({ ...v, messages: v.messages.map((m) => ({ ...m, text })) });
			const live = family.live.map(falsify);
			const trash = family.trash.map((e) => ({ ...e, version: falsify(e.version) }));
			const records = new Map(family.deletes);
			if (r.chance(0.5)) {
				const id = `d${next++}`;
				const ids = new Set(live[at].messages.map((m) => m.id));
				deletes.set(id, { root, ids });
				records.set(id, { ids, cancelled: false });
				live[at].messages.push(message(d));
				if (root.startsWith("P")) practiceDeleted = true;
			}
			update(d, root, { live, trash, deletes: records }, rules);
		},
		mirror() {
			if (!rules.mirrorWrites) return; // the mirror never writes a synced lesson
			const [phone, computer] = [r.pick(phones), r.pick(computers)];
			for (const [root, family] of phone.lessons)
				save(phone, root, { ...family, live: familyOf(computer, root).live.slice(0, 1) }, rules);
		},
	};
	/** The learner deleted all messages of this version, with one delete. */
	const wasDeleted = (root, version) =>
		[...deletes.values()].some(
			(x) => x.root === root && core(version.messages, strict).every((m) => x.ids.has(m.id)),
		);
	/** Nothing that a device had can go away in a sync. It is in a lesson or in the Trash. */
	const checked = (action, ...some) => {
		const before = some.map((d) => messagesOf(d, strict));
		try {
			action();
		} catch (error) {
			if (!(error instanceof Cut)) throw error;
			for (const d of some) restart(d, rules);
		}
		for (const [i, d] of some.entries()) {
			const after = messagesOf(d, strict);
			for (const id of before[i]) if (!after.has(id)) return "a message is lost";
			for (const [root, entry] of entries(d))
				if (!wasDeleted(root, entry.version)) return "a lesson is in the Trash with no delete";
		}
		return null;
	};
	const syncPair = (phone, computer) =>
		checked(() => sync(phone, computer, rules, world), phone, computer);

	for (let i = 0; i < shape.steps; i++) {
		time++;
		const what = r.below(100);
		const event = EVENTS.find((e) => what < e[shape.manyBackups ? 2 : 1]);
		let broken = null;
		if (!event) broken = syncPair(r.pick(phones), r.pick(computers));
		else if (event[0] === "mirror") broken = checked(act.mirror, ...phones);
		else if (event[0] === "remove") {
			const d = r.pick(devices);
			broken = checked(() => act.remove(d), d);
		} else act[event[0]](r.pick(devices));
		if (broken) return broken;
		if (devices.some((d) => tooManyReviews(d, practiced))) return "a review counts twice";
	}

	quiet = true;
	time += 100;
	for (const d of devices) d.clock = 0;
	for (let i = 0; i < 5; i++)
		for (const phone of phones)
			for (const computer of computers) {
				const broken = syncPair(phone, computer);
				if (broken) return broken;
			}
	// No new edits: one more round must change nothing, also between two syncs.
	const settled = state(devices[0]);
	if (devices.some((d) => state(d) !== settled)) return "the devices do not become equal";
	for (const phone of phones)
		for (const computer of computers) {
			syncPair(phone, computer);
			if (devices.some((d) => state(d) !== settled)) return "a lesson changes in each sync";
		}
	const [device] = devices; // all lessons are equal now
	for (const [root, { live }] of device.lessons) {
		// The check does not count a marker message, because the learner does not see it.
		const lists = live.map((v) => core(v.messages, strict).filter((m) => !m.marker));
		if (lists.some((a, i) => lists.some((b, k) => i !== k && startsWith(b, a))))
			return "a lesson is there two times";
		if (new Set(recordsOf(root, live).map((x) => x.id)).size !== live.length)
			return "two lessons have one id";
		for (const { messages, title } of live) {
			const given = title && names.find((n) => n.text === title.text);
			if (given && !startsWith(messages, given.messages))
				return "a version has the name of another version";
		}
	}
	// A restored lesson stays, if no other delete covers it. A backup can remove the restore.
	if (!anyBackup)
		for (const { root, messages, known } of restores) {
			const later = [...deletes].some(
				([id, x]) => x.root === root && !known.has(id) && covers(x, messages, strict),
			);
			const list = core(messages, strict);
			if (!later && !familyOf(device, root).live.some((v) => startsWith(v.messages, list)))
				return "a restored lesson does not stay";
		}
	if (!anyBackup)
		for (const [root, family] of device.lessons)
			if (family.live.some((v) => isDeleted(v.messages, family.deletes, strict)))
				return "a deleted lesson comes back";
	if (devices.some((d) => tooManyReviews(d, practiced))) return "a review counts twice";
	const results = (d) => JSON.stringify([...d.ledger].sort());
	if (!practiceDeleted && !anyBackup && devices.some((d) => results(d) !== results(device)))
		return "the practice results are different";
	return null;
}
/** More results than practice sessions, for one step. */
function tooManyReviews(d, practiced) {
	const seen = new Set();
	for (const key of d.ledger.keys()) {
		const plain = key.replace(/~\S+/, "");
		if (seen.has(plain) || !practiced.has(plain)) return true;
		seen.add(plain);
	}
	return false;
}

// ─── Start ───────────────────────────────────────────────────────────────────

const SHAPES = [
	{ phones: 1, computers: 2, steps: 40 },
	{ phones: 1, computers: 1, steps: 30 },
	{ phones: 2, computers: 2, steps: 60 },
	{ phones: 1, computers: 1, steps: 40, manyBackups: true },
];
function test(check, runs, seconds) {
	const until = Date.now() + seconds * 1000;
	const broken = {};
	let done = 0;
	let example;
	for (; done < runs && Date.now() < until; done++) {
		const seed = FIRST_SEED + done;
		const result = check(seed);
		if (!result) continue;
		broken[result] = (broken[result] ?? 0) + 1;
		example ??= { seed, result };
	}
	return { done, broken, example };
}
const withRules = (rules) => (seed) => run(seed, rules, SHAPES[seed % SHAPES.length]);

let bad = false;
const report = (ok, text, ...more) => {
	if (!ok) bad = true;
	console.log(`${ok ? "ok " : "BAD"} ${text}`, ...more);
};
for (const [name, sequence] of Object.entries(SEQUENCES)) {
	const result = sequence({});
	report(result === null, `the rules of the ADR, sequence "${name}"`, result ?? "");
}
for (const [name, check] of [
	["first ADR, two computers", first.twoComputers],
	["first ADR, restored backup", first.restoredBackup],
]) {
	const { done, broken, example } = test(check, FAULT_RUNS, 600);
	report(example, `must fail: ${name} (${done} runs)`, broken);
}
for (const [name, { rules, sequence }] of Object.entries(FAULTS)) {
	const { done, broken, example } = test(withRules(rules), FAULT_RUNS, 600);
	const fixed = sequence && SEQUENCES[sequence](rules);
	report(
		sequence ? fixed : example,
		`must fail: ${name} (${done} runs)`,
		broken,
		sequence ? `fixed sequence: ${fixed}` : "",
	);
}
const { done, broken, example } = test(withRules({}), RUNS, SECONDS);
report(
	!example && done === RUNS,
	`the rules of the ADR (${done} runs, first seed ${FIRST_SEED})`,
	broken,
	example ?? "",
);
process.exitCode = bad ? 1 : 0;
