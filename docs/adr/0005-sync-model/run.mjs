#!/usr/bin/env node
// The model of ADR 0005 (two-way sync). It is not app code. It runs random
// sequences on some phones and computers, with lost requests, lost answers,
// backups, deletes, conflicts and practice, and it checks the promises of the
// ADR after each sync and at the end.
//
// Usage: node docs/adr/0005-sync-model/run.mjs [runs] [seconds]
//   Each rule set in FAULTS must fail, or the model proves nothing. The rules
//   of the ADR must pass. The exit code is 1 when one of these is not true.
//
// `rules.mjs` has the rules of the ADR, `first-rules.mjs` has the first version of
// the lesson rules, and this file has the random world and the checks.
//
// A lesson family has a root id and versions. A version is a list of messages.
// A message: { id, at, phone, machine, step, grade }.

import { first } from "./first-rules.mjs";
import { random } from "./random.mjs";
import {
	copyOf,
	core,
	Cut,
	deleteVersion,
	isDeleted,
	keep,
	keyOf,
	newDevice,
	put,
	recordsOf,
	settle,
	startsWith,
	sync,
	versionsOf,
} from "./rules.mjs";

const RUNS = Number(process.argv[2] ?? 20000);
const SECONDS = Number(process.argv[3] ?? 240);

/** Each entry turns one rule of the ADR off, or back to the first version of the ADR. */
const FAULTS = {
	"the computer's version keeps the id": { computerKeepsId: true },
	"no mark for a restored backup": { mark: "none" },
	"a plain counter in place of the random mark": { mark: "counter" },
	"the mark is set before the phone compares it": { mark: "early" },
	"a copy has its own practice results (finding 8)": { copyLedger: true },
	"a failed reply counts as a message (finding 10)": { machineCounts: true },
	"the longer version wins": { longerWins: true },
	"the mirror writes synced lessons (finding 1)": { mirrorWrites: true },
	"a delete ignores newer messages": { bluntDelete: true },
};

// ─── The random world and the checks ─────────────────────────────────────────

const lessonState = (d) =>
	JSON.stringify(
		[...d.lessons]
			.sort()
			.map(([root, versions]) => recordsOf(root, versions).map((r) => [r.id, keyOf(r.version)])),
	);
const fullState = (d) => `${lessonState(d)} ${JSON.stringify([...d.titles].sort())}`;
const liveIds = (d, rules) =>
	new Set(
		[...d.lessons.values()]
			.flat()
			.flatMap((v) => core(v, rules))
			.map((m) => m.id),
	);

/** Of 100 events: writes to 45, deletes to 52, and so on. The others are syncs. */
const NORMAL = {
	write: 45,
	remove: 52,
	rename: 57,
	backup: 61,
	restore: 64,
	answer: 67,
	mirror: 69,
};
const MANY_RESTORES = {
	write: 18,
	remove: 30,
	rename: 32,
	backup: 42,
	restore: 52,
	answer: 55,
	mirror: 56,
};

/** One random run. Returns null, or the name of the promise that broke. */
function run(seed, rules, shape) {
	const r = random(seed);
	const phones = Array.from({ length: shape.phones }, (_, i) => newDevice(`phone${i}`, true));
	const computers = Array.from({ length: shape.computers }, (_, i) =>
		newDevice(`computer${i}`, false),
	);
	const devices = [...phones, ...computers];
	const strict = { ...rules, machineCounts: false };
	const learnerDeleted = new Set(); // messages of versions that the learner deleted
	const exchanged = new Map(); // "phone computer" -> deletes that both knew after a sync
	const practiced = new Set(); // "root step" of each practice session with a result
	let backups = new Map();
	let clock = 0;
	let next = 0;
	const fromBackup = new Map(); // computer -> the messages that a restore brought back
	let practiceDeleted = false;
	let anyRestore = false;
	let quiet = false;

	const message = (d, extra = {}) => ({
		id: `m${next++}${r.below(1e6).toString(36)}`,
		at: ++clock + (r.chance(0.2) ? r.below(40) - 20 : 0), // a wrong clock
		phone: d.phone,
		...extra,
	});
	const nextMessage = (d, root) => {
		if (r.chance(0.15)) return message(d, { machine: true });
		if (!root.startsWith("P") || r.chance(0.4)) return message(d);
		const step = r.below(2);
		practiced.add(`${root} ${step}`);
		return message(d, { step, grade: r.below(3) });
	};
	const write = (d) => {
		const root = r.pick([...d.lessons.keys(), null]);
		if (root === null) {
			const id = `${r.chance(0.4) ? "P" : "L"}${next++}`;
			return put(d, id, [[message(d)]], rules);
		}
		const versions = versionsOf(d, root);
		const at = r.below(versions.length);
		const longer = [...versions[at], nextMessage(d, root)];
		// A device keeps the ids of its versions until the next merge.
		put(
			d,
			root,
			rules.computerKeepsId
				? versions.with(at, longer)
				: settle(versions.with(at, longer), d.deleted.get(root), rules),
			rules,
		);
	};
	/** The learner decided again, so a delete of these messages needs no question. */
	const decideAgain = (messages) => {
		for (const set of exchanged.values()) for (const m of messages) set.delete(m.id);
	};
	const remove = (d) => {
		const root = r.pick([...d.lessons.keys(), null]);
		if (root === null) return;
		const version = r.pick(versionsOf(d, root));
		for (const m of version) learnerDeleted.add(m.id);
		decideAgain(version);
		if (root.startsWith("P")) practiceDeleted = true;
		deleteVersion(d, root, version, rules);
	};
	const rename = (d) => {
		const root = r.pick([...d.lessons.keys(), null]);
		if (root === null) return;
		const { id } = r.pick(recordsOf(root, versionsOf(d, root)));
		d.titles.set(id, {
			change: (d.titles.get(id)?.change ?? 0) + 1,
			phone: d.phone,
			text: `t${next++}`,
		});
	};
	const world = {
		cut: () => {
			if (!quiet && r.chance(0.04)) throw new Cut();
		},
		during: () => {
			if (!quiet && r.chance(0.1)) write(r.pick(devices));
		},
		busy: () => !quiet && r.chance(0.05),
		mark: () => `k${next++}`,
		message,
	};
	const answer = () => {
		for (const phone of phones)
			for (const { held } of phone.peers.values())
				for (const [root, known] of held) {
					if (known !== null) continue;
					held.set(root, r.pick(["keep", "delete"]));
					if (held.get(root) === "delete")
						decideAgain(devices.flatMap((d) => versionsOf(d, root).flat()));
				}
		for (const computer of computers) {
			for (const [root, deleted] of computer.waiting) {
				if (r.chance(0.5)) {
					keep(computer, root, deleted, rules, world);
					continue;
				}
				for (const v of versionsOf(computer, root).filter((x) => isDeleted(x, deleted, rules))) {
					decideAgain(v);
					deleteVersion(computer, root, v, rules);
				}
			}
			computer.waiting.clear();
			computer.deletesByPhones = 0;
		}
	};
	/** A sync with the checks "nothing is lost" and "a restored lesson does not go without a question". */
	const checkedSync = (phone, computer) => {
		const before = [phone, computer].map((d) => liveIds(d, strict));
		const known = exchanged.get(`${phone.name} ${computer.name}`) ?? new Set();
		const back = fromBackup.get(computer.name);
		const markBefore = phone.peers.get(computer.name)?.confirmed;
		// Both devices knew the delete of these versions, and a restore brought them back.
		const restored = [...computer.lessons.values()]
			.flat()
			.map((v) => core(v, strict))
			.filter((v) => v.length > 0 && v.every((m) => known.has(m.id) && back?.has(m.id)));
		try {
			sync(phone, computer, rules, world);
		} catch (error) {
			if (!(error instanceof Cut)) throw error;
		}
		const after = [phone, computer].map((d) => liveIds(d, strict));
		for (const i of [0, 1])
			for (const id of before[i])
				if (!after[i].has(id) && !learnerDeleted.has(id)) return "a message is lost";
		for (const v of restored)
			if (!after[1].has(v.at(-1).id)) return "a restored lesson is deleted again with no question";
		// A sync that stops before the new mark is confirmed sends no delete. Then the
		// phone's delete is only an unsent one, also when the computer has the same.
		if (phone.peers.get(computer.name)?.confirmed === markBefore) return null;
		for (const [root, ids] of phone.deleted)
			for (const id of ids) if (computer.deleted.get(root)?.has(id)) known.add(id);
		exchanged.set(`${phone.name} ${computer.name}`, known);
		return null;
	};
	const restore = (computer) => {
		const backup = backups.get(computer.name);
		if (!backup) return;
		Object.assign(computer, structuredClone(backup));
		fromBackup.set(computer.name, liveIds(computer, strict));
		anyRestore = true;
	};
	const mirror = (phone, computer) => {
		if (!rules.mirrorWrites) return; // the mirror never writes a synced lesson
		for (const root of [...phone.lessons.keys()])
			put(phone, root, versionsOf(computer, root).slice(0, 1), rules);
	};

	const limit = shape.manyRestores ? MANY_RESTORES : NORMAL;
	for (let i = 0; i < shape.steps; i++) {
		const what = r.below(100);
		if (what < limit.write) write(r.pick(devices));
		else if (what < limit.remove) remove(r.pick(devices));
		else if (what < limit.rename) rename(r.pick(devices));
		else if (what < limit.backup) {
			const computer = r.pick(computers);
			backups.set(computer.name, copyOf(computer));
		} else if (what < limit.restore) restore(r.pick(computers));
		else if (what < limit.answer) answer();
		else if (what < limit.mirror) {
			const phone = r.pick(phones);
			const before = liveIds(phone, strict);
			mirror(phone, r.pick(computers));
			const after = liveIds(phone, strict);
			for (const id of before) if (!after.has(id)) return "a message is lost";
		} else {
			const broken = checkedSync(r.pick(phones), r.pick(computers));
			if (broken) return broken;
		}
		for (const d of devices) if (tooManyReviews(d, practiced)) return "a review counts twice";
	}

	quiet = true;
	backups = new Map();
	const round = () => {
		for (const phone of phones)
			for (const computer of computers) {
				const broken = checkedSync(phone, computer);
				if (broken) return broken;
			}
		return null;
	};
	for (let i = 0; i < 6; i++) {
		answer();
		const broken = round();
		if (broken) return broken;
	}
	// No new edits: one more round must change nothing, also between two syncs.
	const settled = devices.map(fullState);
	if (settled.some((state) => state !== settled[0])) return "the devices do not become equal";
	for (const phone of phones)
		for (const computer of computers) {
			checkedSync(phone, computer);
			if (devices.some((d, i) => fullState(d) !== settled[i]))
				return "a lesson changes in each sync";
		}
	for (const d of devices) {
		for (const [root, versions] of d.lessons) {
			const cores = versions.map((v) => core(v, strict));
			if (cores.some((a, i) => cores.some((b, k) => i !== k && startsWith(b, a))))
				return "a lesson is there two times";
			if (new Set(recordsOf(root, versions).map((x) => x.id)).size !== versions.length)
				return "two lessons have one id";
		}
		if (tooManyReviews(d, practiced)) return "a review counts twice";
		if (
			!practiceDeleted &&
			!anyRestore &&
			[...phones, ...computers].some(
				(x) =>
					JSON.stringify([...x.ledger].sort()) !== JSON.stringify([...devices[0].ledger].sort()),
			)
		)
			return "the practice results are different";
	}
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
	{ phones: 1, computers: 1, steps: 40, manyRestores: true },
];
function test(check, runs, seconds) {
	const until = Date.now() + seconds * 1000;
	const broken = {};
	let done = 0;
	let example;
	for (; done < runs && Date.now() < until; done++) {
		const result = check(done);
		if (!result) continue;
		broken[result] = (broken[result] ?? 0) + 1;
		example ??= { seed: done, result };
	}
	return { done, broken, example };
}

const withRules = (rules) => (seed) => run(seed, rules, SHAPES[seed % SHAPES.length]);

let bad = false;
const mustFail = [
	["first ADR, two computers (finding 3)", first.twoComputers],
	["first ADR, restored backup (finding 2)", first.restoredBackup],
	...Object.entries(FAULTS).map(([name, rules]) => [name, withRules(rules)]),
];
for (const [name, check] of mustFail) {
	const { done, broken, example } = test(check, 3000, 120);
	if (!example) bad = true;
	console.log(
		`${example ? "fails, as it must" : "PASSES, BUT MUST FAIL"}: ${name} (${done} runs)`,
		broken,
	);
}
const { done, broken, example } = test(withRules({}), RUNS, SECONDS);
if (example || done === 0) bad = true;
console.log(
	`${example ? "FAILS" : "passes"}: the rules of the ADR (${done} runs)`,
	broken,
	example ?? "",
);
process.exitCode = bad ? 1 : 0;
