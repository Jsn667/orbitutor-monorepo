// The lesson, delete, trash, title and practice rules of ADR 0005, for one sync of
// one phone with one computer. `rules` turns one rule off (see FAULTS in run.mjs).
//
// A version: { messages, title }. A title: { change, phone, text }.
// A message: { id, text, at, phone, machine, step, grade }. The rules compare ids. Each
// device keeps its own content for a message id that it has, so a sync replaces nothing.
// A family on a device: { live, trash, deletes }.
//   trash: [{ version, left }], where `left` is null until the learner saw the notice.
//   deletes: delete id -> { ids, cancelled }.

/** How far a change number can be in front of the receiver's clock ("one day"). */
export const DAY = 50;
/** The days that a version stays in the Trash after the notice. */
export const TRASH_DAYS = 3;

// ─── The merge rules (sections 2 to 4 of the ADR) ────────────────────────────

/** The messages without the machine entries at the end. */
export function core(messages, rules) {
	let end = messages.length;
	if (!rules.machineCounts) while (end > 0 && messages[end - 1].machine) end--;
	return messages.slice(0, end);
}
export const keyOf = (messages) => messages.map((m) => m.id).join(" ");
export const startsWith = (list, start) =>
	start.length <= list.length && start.every((m, i) => m.id === list[i].id);
const isStartOf = (a, b, rules) => startsWith(b.messages, core(a.messages, rules));

export function covers(event, messages, rules) {
	if (event.cancelled) return false;
	const list = core(messages, rules);
	return rules.bluntDelete
		? list.some((m) => event.ids.has(m.id))
		: list.every((m) => event.ids.has(m.id));
}
export const isDeleted = (messages, deletes, rules) =>
	[...deletes.values()].some((event) => covers(event, messages, rules));

/** The order at a fork: made on a computer, then the earlier one, then the id. */
function compareVersions(a, b) {
	const [x, y] = [a.messages, b.messages];
	let i = 0;
	while (i < x.length && i < y.length && x[i].id === y[i].id) i++;
	if (i === x.length || i === y.length) return x.length - y.length;
	return (
		x[i].phone - y[i].phone ||
		(x[i].at ?? 0) - (y[i].at ?? 0) || // a missing time is 0
		(x[i].id < y[i].id ? -1 : 1)
	);
}

/** Without the versions that are a start of another version. */
function longest(versions, rules) {
	const list = [...versions].sort(
		(a, b) =>
			core(b.messages, rules).length - core(a.messages, rules).length ||
			b.messages.length - a.messages.length ||
			(keyOf(a.messages) < keyOf(b.messages) ? -1 : 1),
	);
	const kept = [];
	for (const v of list) if (!kept.some((k) => isStartOf(v, k, rules))) kept.push(v);
	return kept;
}

/** The higher number wins, then a change from a computer, then the text. */
const newerTitle = (a, b) => {
	if (!a || !b) return a ?? b;
	return (a.change - b.change || b.phone - a.phone || (a.text > b.text ? 1 : -1)) > 0 ? a : b;
};

/**
 * Splits all known versions into the lessons and the Trash. It is a function of its
 * input only, so a crash or a repeated request cannot give another result.
 * `mine`: the versions that this device has, also from its Trash. `theirs`: received ones.
 */
export function settle(mine, theirs, deletes, rules) {
	const all = [...mine.map((e) => e.version), ...theirs];
	// A version takes the newest name of each version that it continues.
	const named = (v) => ({
		messages: v.messages,
		title: all.filter((u) => isStartOf(u, v, rules)).reduce((t, u) => newerTitle(t, u.title), null),
	});
	let live = longest(
		all.filter((v) => !isDeleted(v.messages, deletes, rules)),
		rules,
	).map(named);
	if (rules.longerWins) live = live.slice(0, 1);
	live.sort(compareVersions);
	if (rules.noTrash) return { live, trash: [] };
	// Each device puts its own versions in its Trash. A live version replaces a start of it
	// only here, where the content of the shared messages is the device's own (see merge).
	const dead = mine.filter((e) => isDeleted(e.version.messages, deletes, rules));
	const kept = longest(
		dead.map((e) => e.version),
		rules,
	).filter((v) => !live.some((l) => isStartOf(v, l, rules)));
	const trash = kept.map((v) => ({
		version: named(v),
		left: rules.noNotice ? TRASH_DAYS : dead.find((e) => e.version === v).left,
	}));
	return { live, trash };
}

/** The record ids of the versions of one lesson. */
export function recordsOf(root, versions) {
	const earlier = new Set();
	return versions.map((version, i) => {
		const own = version.messages.find((m) => !earlier.has(m.id));
		for (const m of version.messages) earlier.add(m.id);
		return { id: i === 0 ? root : `${root}~${own.id}`, version };
	});
}

// ─── Devices ─────────────────────────────────────────────────────────────────

export const newDevice = (name, phone) => ({
	name,
	phone,
	clock: 0, // how wrong the clock is
	lessons: new Map(), // root -> family
	ledger: new Map(), // "practice step" -> { grade, at }
	files: new Map(), // computer only: root -> { records, sync }, the files on the disk
});
export const familyOf = (d, root) =>
	d.lessons.get(root) ?? { live: [], trash: [], deletes: new Map() };
const own = (family) => [
	...family.live.map((version) => ({ version, left: null })),
	...family.trash,
];

/** Saves a family. A computer can stop after each file (`cut`). A phone has a transaction. */
export function save(d, root, family, rules, cut = () => {}) {
	d.lessons.set(root, family);
	for (const { id, version } of recordsOf(root, family.live))
		for (const m of version.messages)
			if (m.grade !== undefined) review(d, `${rules.copyLedger ? id : root} ${m.step}`, m);
	if (d.phone) return;
	const disk = d.files.get(root) ?? { records: new Map(), sync: null };
	d.files.set(root, disk);
	const records = new Map(recordsOf(root, family.live).map((r) => [r.id, r.version]));
	// First one file with the complete family, then the lesson files, then the end mark.
	const { trash, deletes } = family;
	disk.sync = { trash, deletes: new Map(deletes), all: rules.noJournal ? [] : family.live };
	cut();
	for (const [id, version] of records) {
		disk.records.set(id, version);
		cut();
	}
	for (const id of [...disk.records.keys()]) {
		if (records.has(id)) continue;
		disk.records.delete(id);
		cut();
	}
	disk.sync = { ...disk.sync, all: [] };
}
/** The start of the desktop app: it knows only the files. */
export function restart(d, rules) {
	if (d.phone) return;
	d.lessons = new Map();
	for (const [root, { records, sync }] of d.files) {
		const deletes = sync?.deletes ?? new Map();
		const mine = [...records.values(), ...(sync?.all ?? [])].map((version) => ({
			version,
			left: null,
		}));
		save(
			d,
			root,
			{ ...settle([...mine, ...(sync?.trash ?? [])], [], deletes, rules), deletes },
			rules,
		);
	}
}
function review(d, key, { grade, at }) {
	const known = d.ledger.get(key);
	const time = at ?? 0;
	d.ledger.set(
		key,
		known
			? { grade: Math.min(known.grade, grade), at: Math.min(known.at, time) }
			: { grade, at: time },
	);
}

// ─── What the learner does ───────────────────────────────────────────────────

export const update = (d, root, family, rules) =>
	save(
		d,
		root,
		{ ...settle(own(family), [], family.deletes, rules), deletes: family.deletes },
		rules,
	);
/** A delete goes to the Trash, as on each other device. The learner knows it, so its
 *  days start at once. */
export function deleteVersion(d, root, version, id, rules) {
	const family = familyOf(d, root);
	const deletes = new Map(family.deletes);
	deletes.set(id, { ids: new Set(version.messages.map((m) => m.id)), cancelled: false });
	update(d, root, { ...family, deletes }, rules);
	const { trash } = familyOf(d, root);
	if (trash.length === 0) return;
	const key = keyOf(version.messages);
	const seen = trash.map((e) =>
		keyOf(e.version.messages) === key ? { ...e, left: TRASH_DAYS } : e,
	);
	save(d, root, { ...familyOf(d, root), trash: seen }, rules);
}
/** "Restore" cancels each delete that covers the version. */
export function restoreVersion(d, root, entry, world, rules) {
	const family = familyOf(d, root);
	const { messages } = entry.version;
	const deletes = new Map(family.deletes);
	if (rules.markerMessage) {
		const version = {
			...entry.version,
			messages: [...messages, { ...world.message(d), marker: true }],
		};
		const trash = family.trash.map((e) => (e === entry ? { ...e, version } : e));
		return update(d, root, { ...family, trash }, rules);
	}
	for (const [id, event] of deletes)
		if (covers(event, messages, rules)) deletes.set(id, { ...event, cancelled: true });
	update(d, root, { ...family, deletes }, rules);
}
export function rename(d, root, version, text, now, rules) {
	const last = version.title?.change ?? 0;
	const change = rules.numbers === "counter" ? last + 1 : Math.max(last + 1, now);
	const family = familyOf(d, root);
	const title = { change, phone: d.phone, text };
	const live = family.live.map((v) => (v === version ? { ...v, title } : v));
	update(d, root, { ...family, live }, rules);
	return title;
}

// ─── One sync (section 1) ────────────────────────────────────────────────────

export class Cut extends Error {}

/** `world` gives: cut() can stop the sync, during() can change a device, now(d). */
export function sync(phone, computer, rules, world) {
	for (const d of [phone, computer]) renumber(d, world.now(d), rules);
	for (const root of new Set([...computer.lessons.keys(), ...phone.lessons.keys()])) {
		if (world.busy()) continue;
		merge(computer, root, familyOf(phone, root), computer, rules, world);
		world.cut();
		world.during();
		merge(phone, root, familyOf(computer, root), computer, rules, world);
		world.cut();
	}
	for (const [key, line] of computer.ledger) review(phone, key, line);
}

function merge(d, root, received, computer, rules, world) {
	// A delete record for a family that this device does not know changes nothing.
	if (!d.lessons.has(root) && received.live.length === 0) return;
	const mine = familyOf(d, root);
	const first = familyOf(computer, root).live[0];
	const deletes = new Map(mine.deletes);
	for (const [id, event] of received.deletes)
		deletes.set(id, {
			// Only `cancelled` of a known record can change.
			ids: rules.replaceRecord ? event.ids : (deletes.get(id)?.ids ?? event.ids),
			cancelled: event.cancelled || (deletes.get(id)?.cancelled ?? false),
		});
	// In one family, a message id has one content: the device's own, or the first received.
	const content = new Map();
	for (const { messages } of [...own(mine).map((e) => e.version), ...received.live])
		for (const m of messages) if (!content.has(m.id)) content.set(m.id, m);
	const theirs = received.live.map((v) => ({
		messages: rules.replaceContent ? v.messages : v.messages.map((m) => content.get(m.id)),
		title: takeTitle(v, mine, world.now(d), rules),
	}));
	let before = own(mine);
	if (rules.replaceContent && d.phone) before = withContentOf(received.live, before);
	const next = settle(before, theirs, deletes, rules);
	if (rules.computerKeepsId && first) {
		const keeps = next.live.find((v) => isStartOf(first, v, rules));
		if (keeps) next.live = [keeps, ...next.live.filter((v) => v !== keeps)];
	}
	if (rules.titleById) titlesById(root, next.live, mine.live, received.live);
	save(d, root, { ...next, deletes }, rules, world.cut);
}

/** The rule of 777788fd: the phone takes the content of the computer. */
function withContentOf(versions, entries) {
	const content = new Map(versions.flatMap((v) => v.messages.map((m) => [m.id, m])));
	return entries.map((e) => {
		const messages = e.version.messages.map((m) => content.get(m.id) ?? m);
		return e.left === null ? { ...e, version: { ...e.version, messages } } : e;
	});
}

/** A number that is too far in front of the clock counts as 0: each other name wins. */
function takeTitle({ title, messages }, mine, now, rules) {
	if (!title || rules.numbers === "counter" || rules.numbers === "open") return title;
	if (rules.numbers === "limit") {
		const last = mine.live.find((v) => v.messages[0].id === messages[0].id)?.title?.change ?? 0;
		return title.change > last + 3 ? null : title; // 1000 in the ADR of 8aa9910f
	}
	return title.change > now + DAY ? { ...title, change: 0 } : title;
}
/** A device corrects its own numbers after its clock was wrong. */
function renumber(d, now, rules) {
	if (rules.numbers) return;
	for (const [root, family] of d.lessons) {
		if (!family.live.some((v) => v.title?.change > now + DAY)) continue;
		const live = family.live.map((v) =>
			v.title?.change > now + DAY ? { ...v, title: { ...v.title, change: now } } : v,
		);
		save(d, root, { ...family, live }, rules);
	}
}
/** The rule of 8aa9910f: a name belongs to a record id, not to a version. */
function titlesById(root, next, ...known) {
	const names = new Map();
	for (const versions of known)
		for (const { id, version } of recordsOf(root, versions))
			names.set(id, newerTitle(names.get(id) ?? null, version.title));
	for (const { id, version } of recordsOf(root, next)) version.title = names.get(id) ?? null;
}
