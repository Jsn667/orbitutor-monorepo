/**
 * The property test of the graph rules (ADR 0005, sections 4 and 6): one phone
 * and two computers learn, delete, restore and send false lines. No line goes
 * away, each device gets all lines, and the transfers end.
 *
 * A long run: `npm run test:sync -w @orbitutor/server`. See `sync-lesson-model.test.ts`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deleteVersion, newFamily, restoreVersion } from "@orbitutor/core/sync/index";
import { chain, emptyTrashOf, GRAPH_FAULTS, node, randomGraphRun, syncFamily, syncGraph, threeDevices, viewOf, type GraphFault } from "./helpers/sync-graph-world.ts";
import { clock, reply, version } from "./helpers/sync-records.ts";

const RUNS = Number(process.env.SYNC_RUNS ?? 60);
const FIRST_SEED = Number(process.env.SYNC_SEED ?? 0);
const FAULT_RUNS = Number(process.env.SYNC_FAULT_RUNS ?? 300);

describe("each faulty rule of the graph breaks a promise", () => {
	for (const fault of GRAPH_FAULTS)
		it(fault, () => {
			for (let seed = 0; seed < FAULT_RUNS; seed++) if (randomGraphRun(seed, fault) !== null) return;
			assert.fail(`no random run of ${FAULT_RUNS} found this fault`);
		});
});

it(`the graph rules keep each promise in ${RUNS} random runs from the seed ${FIRST_SEED}`, () => {
	for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS; seed++) assert.equal(randomGraphRun(seed), null, `seed ${seed}`);
});

it("an argument comes back after the computer erased its idea", () => {
	// The computer refuses the argument, and the same sync does not send the idea. A long run found this seed.
	assert.equal(randomGraphRun(200221), null);
	const [phone, , computer] = threeDevices();
	const [L, M] = ["chat_mv27rrra_feff23b6", "chat_mv293wv5_10656952"];
	for (const id of [L, M]) phone.families.set(id, newFamily(id, [version([reply(`m${id}`)])]));
	const point = [{ chatId: L, messageId: `m${L}` }];
	phone.lines.nodes.push(node("n_000000000001", point), node("n_000000000002", [{ chatId: M, messageId: `m${M}` }]));
	const [a, b] = ["arg_000000000001", "arg_000000000002"];
	phone.lines.chains.push(chain(a, ["n_000000000001"], "n_000000000002", point), chain(b, ["n_000000000002"], "n_000000000001", point));
	// The computer does not have the lesson L, so the arguments wait for the first idea.
	syncFamily(phone, computer, M);
	syncGraph(phone, computer);
	assert.deepEqual([computer.lines.nodes.length, computer.lines.chains.length], [1, 0]);
	computer.lines.nodes = [];
	const sync = () => syncFamily(phone, computer, L) + syncGraph(phone, computer);
	sync();
	assert.equal(computer.lines.chains.length, 0);
	sync();
	assert.deepEqual(computer.lines.chains.map((line) => line.id), [a, b]);
	sync();
	assert.equal(sync(), 0);
});

describe("a restore after the Trash of one device is empty", () => {
	const L = "chat_mv27rrra_feff23b6";
	const M = "chat_mv293wv5_10656952";
	/** The lesson is from `maker`. `first` deletes it and empties its Trash. The other device restores it. */
	const ideasAfter = (maker: "phone" | "computer", first: "phone" | "computer", fault?: GraphFault) => {
		const [phone, computer] = threeDevices();
		const by = { phone, computer };
		for (const [name, id, idea] of [[maker, L, "n_000000000001"], ["computer", M, "n_000000000002"]] as const) {
			by[name].families.set(id, newFamily(id, [version([reply(`m${id}`)])]));
			by[name].lines.nodes.push(node(idea, [{ chatId: id, messageId: `m${id}` }]));
		}
		const sync = () => {
			for (const id of [L, M]) syncFamily(phone, computer, id);
			syncGraph(phone, computer, {}, fault);
		};
		sync();
		const [one, other] = first === "phone" ? [phone, computer] : [computer, phone];
		const family = one.families.get(L)!;
		one.families.set(L, deleteVersion(family, family.versions[0]!, "delete-nodes", "d", clock(one.kind)));
		emptyTrashOf(one, fault);
		sync();
		const hidden = [phone, computer].map((d) => viewOf(d).nodes.length);
		const trashed = other.families.get(L)!;
		other.families.set(L, restoreVersion(trashed, trashed.trash[0]!.version, clock(other.kind)));
		for (let i = 0; i < 3; i++) sync();
		return [hidden, [phone, computer].map((d) => viewOf(d).nodes.length)];
	};
	for (const maker of ["phone", "computer"] as const)
		for (const first of ["phone", "computer"] as const) it(`brings back the ideas (a lesson of the ${maker}, deleted on the ${first})`, () => assert.deepEqual(ideasAfter(maker, first), [[1, 1], [2, 2]]));
	it("needs the rule that the phone gets the graph again", () => assert.notDeepEqual(ideasAfter("computer", "phone", "no-forget"), [[1, 1], [2, 2]]));
});
