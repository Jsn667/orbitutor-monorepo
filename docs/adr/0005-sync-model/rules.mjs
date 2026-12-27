// The lesson, delete, title and practice rules of ADR 0005, for one sync of one
// phone with one computer. `rules` turns one rule off (see FAULTS in run.mjs).

const DELETE_LIMIT = 2; // the ADR has 10 in 24 hours; a small number tests more

// ─── The merge rules (section 2 to 4 of the ADR) ─────────────────────────────

/** A version without the machine entries at its end. */
export function core(version, rules) {
	let end = version.length;
	if (!rules.machineCounts) while (end > 0 && version[end - 1].machine) end--;
	return version.slice(0, end);
}
export const keyOf = (version) => version.map((m) => m.id).join(" ");
export const startsWith = (list, start) =>
	start.length <= list.length && start.every((m, i) => m.id === list[i].id);
export const isDeleted = (version, deleted, rules) => {
	if (!deleted) return false;
	const list = core(version, rules);
	return rules.bluntDelete
		? list.some((m) => deleted.has(m.id))
		: list.every((m) => deleted.has(m.id));
};

/** The order at a fork: made on a computer, then the earlier one, then the id. */
function compareVersions(a, b) {
	let i = 0;
	while (i < a.length && i < b.length && a[i].id === b[i].id) i++;
	if (i === a.length || i === b.length) return a.length - b.length;
	const [x, y] = [a[i], b[i]];
	return x.phone - y.phone || x.at - y.at || (x.id < y.id ? -1 : 1);
}

/** All versions that stay, in order. The first one has the id of the lesson. */
export function settle(versions, deleted, rules) {
	const list = versions
		.filter((v) => !isDeleted(v, deleted, rules))
		.sort(
			(a, b) =>
				core(b, rules).length - core(a, rules).length ||
				b.length - a.length ||
				(keyOf(a) < keyOf(b) ? -1 : 1),
		);
	const kept = [];
	for (const v of list) if (!kept.some((k) => startsWith(k, core(v, rules)))) kept.push(v);
	if (rules.longerWins) return kept.slice(0, 1);
	return kept.sort(compareVersions);
}

/** The record ids of the versions of one lesson. */
export function recordsOf(root, versions) {
	const earlier = new Set();
	return versions.map((version, i) => {
		const own = version.find((m) => !earlier.has(m.id));
		for (const m of version) earlier.add(m.id);
		return { id: i === 0 ? root : `${root}~${own.id}`, version };
	});
}

// ─── Devices ─────────────────────────────────────────────────────────────────

export const newDevice = (name, phone) => ({
	name,
	phone,
	lessons: new Map(), // root -> versions
	deleted: new Map(), // root -> set of message ids
	ledger: new Map(), // "practice step" -> { grade, at }
	titles: new Map(), // record id -> { change, phone, text }
	marks: new Map(), // computer: phone name -> mark
	count: 0, // computer: only for the fault "a plain counter"
	deletesByPhones: 0,
	waiting: new Map(), // computer: root -> deletes that wait for a yes
	peers: new Map(), // phone: computer name -> { confirmed, pending, held }
});
export const copyOf = (d) => structuredClone({ ...d, peers: new Map() });
const peerOf = (phone, computer) => {
	let peer = phone.peers.get(computer.name);
	if (!peer) phone.peers.set(computer.name, (peer = { pending: [], held: new Map() }));
	return peer;
};
export const versionsOf = (d, root) => d.lessons.get(root) ?? [];

export function put(d, root, versions, rules) {
	if (versions.length > 0) d.lessons.set(root, versions);
	else d.lessons.delete(root);
	// The device reads the practice results from the transcripts that it has.
	for (const { id, version } of recordsOf(root, versions))
		for (const m of version)
			if (m.grade !== undefined) review(d, `${rules.copyLedger ? id : root} ${m.step}`, m);
}
function review(d, key, { grade, at }) {
	const known = d.ledger.get(key);
	d.ledger.set(
		key,
		known ? { grade: Math.min(known.grade, grade), at: Math.min(known.at, at) } : { grade, at },
	);
}
function addDeleted(d, root, ids) {
	const all = d.deleted.get(root) ?? new Set();
	for (const id of ids) all.add(id);
	d.deleted.set(root, all);
}
export function deleteVersion(d, root, version, rules) {
	addDeleted(
		d,
		root,
		version.map((m) => m.id),
	);
	put(
		d,
		root,
		settle(
			versionsOf(d, root).filter((v) => v !== version),
			d.deleted.get(root),
			rules,
		),
		rules,
	);
}

// ─── One sync (section 1) ────────────────────────────────────────────────────

export class Cut extends Error {}

/** `world` gives: cut() can stop the sync, during() can change a device, mark(). */
export function sync(phone, computer, rules, world) {
	const peer = peerOf(phone, computer);
	compareMark(phone, computer, peer, rules, world);
	answerQuestions(phone, computer, peer, rules, world);
	for (const root of new Set([
		...phone.deleted.keys(),
		...computer.lessons.keys(),
		...phone.lessons.keys(),
	])) {
		if (peer.held.has(root) || computer.waiting.has(root) || world.busy()) continue;
		if (!sendDelete(phone, computer, root, rules)) continue;
		world.cut();
		sendLesson(phone, computer, root, rules, world);
		world.cut();
		world.during();
		takeLesson(phone, computer, root, rules);
		world.cut();
	}
	for (const [key, line] of computer.ledger) review(phone, key, line);
	syncTitles(phone, computer, world);
}

/** Manifest, decision, new mark. The phone saves its decision before it sends the new mark. */
function compareMark(phone, computer, peer, rules, world) {
	const seen = computer.marks.get(phone.name);
	let same = seen !== undefined && (seen === peer.confirmed || peer.pending.includes(seen));
	if (rules.mark === "none") same = true;
	if (rules.mark === "counter") same = computer.count >= (peer.count ?? 0);
	const mark = world.mark();
	if (rules.mark === "early") {
		peer.pending.push(mark);
		computer.marks.set(phone.name, mark);
	}
	world.cut();
	if (!same) {
		for (const root of new Set([...phone.lessons.keys(), ...computer.lessons.keys()]))
			if (disagree(phone, computer, root, rules)) peer.held.set(root, null);
	}
	if (rules.mark !== "early") {
		peer.pending.push(mark);
		world.cut();
		computer.marks.set(phone.name, mark);
		computer.count++;
	}
	world.cut();
	peer.confirmed = mark;
	peer.count = computer.count;
	peer.pending = [];
}
/** One device has a version that the other one deleted. */
const disagree = (phone, computer, root, rules) =>
	versionsOf(computer, root).some((v) => isDeleted(v, phone.deleted.get(root), rules)) ||
	versionsOf(phone, root).some((v) => isDeleted(v, computer.deleted.get(root), rules));

function answerQuestions(phone, computer, peer, rules, world) {
	for (const [root, answer] of [...peer.held]) {
		if (answer === null && disagree(phone, computer, root, rules)) continue;
		if (answer === "keep") {
			keep(computer, root, phone.deleted.get(root), rules, world);
			world.cut();
			keep(phone, root, computer.deleted.get(root), rules, world);
		}
		peer.held.delete(root);
	}
}
/** "Keep" adds a restore marker: a message that no delete record has. */
export function keep(d, root, deleted, rules, world) {
	const versions = versionsOf(d, root).map((v) =>
		isDeleted(v, deleted, rules) ? [...v, world.message(d)] : v,
	);
	put(d, root, versions, rules);
}

/** False: the delete waits for a yes on the computer. */
function sendDelete(phone, computer, root, rules) {
	const dead = versionsOf(computer, root).filter((v) =>
		isDeleted(v, phone.deleted.get(root), rules),
	);
	if (dead.length === 0) return true;
	if (computer.deletesByPhones >= DELETE_LIMIT) {
		computer.waiting.set(root, new Set(phone.deleted.get(root)));
		return false;
	}
	computer.deletesByPhones++;
	for (const v of dead) deleteVersion(computer, root, v, rules);
	return true;
}
function sendLesson(phone, computer, root, rules, world) {
	const mine = versionsOf(computer, root);
	const deleted = computer.deleted.get(root);
	const next = order(settle([...mine, ...versionsOf(phone, root)], deleted, rules), mine, rules);
	// The computer writes the copies first and the lesson last. After a stop
	// between two files, it settles the files that it has when it starts again.
	put(
		computer,
		root,
		order(settle([...mine, ...next.slice(1)], deleted, rules), mine, rules),
		rules,
	);
	world.cut();
	put(computer, root, next, rules);
}
function takeLesson(phone, computer, root, rules) {
	if (computer.deleted.has(root)) addDeleted(phone, root, computer.deleted.get(root));
	const theirs = versionsOf(computer, root);
	put(
		phone,
		root,
		order(
			settle([...versionsOf(phone, root), ...theirs], phone.deleted.get(root), rules),
			theirs,
			rules,
		),
		rules,
	);
}
/** The first version of the ADR: the version that continues the computer's lesson keeps the id. */
function order(versions, computers, rules) {
	if (!rules.computerKeepsId || computers.length === 0) return versions;
	const first = versions.find((v) => startsWith(v, core(computers[0], rules)));
	return first ? [first, ...versions.filter((v) => v !== first)] : versions;
}

/** The higher change number wins, then the computer, then the text. No base and no clock. */
const newerTitle = (a, b) =>
	!b || (a && (a.change - b.change || b.phone - a.phone || (a.text > b.text ? 1 : -1)) > 0) ? a : b;
function syncTitles(phone, computer, world) {
	for (const id of new Set([...phone.titles.keys(), ...computer.titles.keys()])) {
		const title = newerTitle(phone.titles.get(id), computer.titles.get(id));
		computer.titles.set(id, title);
		world.cut();
		phone.titles.set(id, title);
	}
}
