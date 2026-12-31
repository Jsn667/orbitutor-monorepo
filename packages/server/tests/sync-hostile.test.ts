/**
 * Records that a hostile device makes to stop the app or to use its time
 * (ADR 0005, section 9). Each time limit is much higher than the real time, and
 * much lower than the time of the rule before the audit.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GraphChain } from "@orbitutor/core/contracts/graph";
import { simplifyChains } from "@orbitutor/core/graph";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { createTree } from "@orbitutor/core/plan-tree";
import { canMoveFolder, parseSourceOrganization, type SourceOrganization } from "@orbitutor/core/source-organization";
import { shownArguments } from "@orbitutor/core/sync/graph-arguments";

import { receiveGraph } from "@orbitutor/core/sync/graph-merge";
import { graphView } from "@orbitutor/core/sync/graph-view";
import { attachImages, detachImages, imageIdOf } from "@orbitutor/core/sync/images";
import { mergeFamily, newFamily, settleFamily } from "@orbitutor/core/sync/lesson";
import { SYNC_LIMITS } from "@orbitutor/core/sync/limits";
import { parseFamily, parseGraph } from "@orbitutor/core/sync/parse";
import { planFrom } from "@orbitutor/core/sync/plan";
import { newReviewLines } from "@orbitutor/core/sync/practice";
import type { WireFamily } from "@orbitutor/core/sync/types";
import { messagesHash, wireVersion } from "@orbitutor/core/sync/version";
import { random } from "./helpers/sync-random.ts";
import { call, clock, iso, NOW, reply, result, sent, thread, user, version } from "./helpers/sync-records.ts";

const L = "chat_mv27rrra_feff23b6";
const idea = (n: number) => `n_${n.toString(16).padStart(12, "0")}`;
const arrival = { from: "phone", carrier: "p", now: NOW } as const;
const merge = (wire: WireFamily, mine = newFamily(L)) => mergeFamily(L, mine, wire, arrival, () => []).family;
const received = (messages: LhMessage[], extra: object = {}) => parseFamily(sent({ versions: [version(messages, extra)], deletes: [] }), L, "phone");
/** The Mac can be busy. Thus the best of three runs counts. */
const within = (ms: number, action: () => unknown) => {
	let best = Number.POSITIVE_INFINITY;
	for (let i = 0; i < 3 && best > ms; i++) {
		const start = performance.now();
		action();
		best = Math.min(best, performance.now() - start);
	}
	assert.ok(best <= ms, `${Math.round(best)} ms, not ${ms}`);
};
const argument = (n: number, premises: number[], conclusion: number, createdAt = iso(1)): GraphChain => ({ id: `arg_${n.toString(16).padStart(12, "0")}`, premises: premises.map(idea), conclusion: idea(conclusion), createdAt, provenance: [{ chatId: L, messageId: "m" }] });

describe("the plan", () => {
	it("has the same result as `createTree` for random plans", () => {
		let good = 0;
		for (let seed = 0; seed < 600; seed++) {
			const { below, chance } = random(seed);
			const n = 1 + below(7);
			const nodes = Array.from({ length: n }, (_, i) => ({ id: chance(0.02) ? "s0" : `s${i}`, title: chance(0.02) ? "" : "t", ...(chance(0.3) ? { summary: "x" } : {}) }));
			const edges = Array.from({ length: below(9) }, () => {
				const [a, b] = [below(n), below(n)];
				return chance(0.9) ? { from: `s${Math.min(a, b)}`, to: `s${Math.max(a, b)}` } : { from: `s${a}`, to: `s${b + (chance(0.1) ? 1 : 0)}` };
			});
			let tree: unknown = null;
			try {
				tree = createTree(nodes, edges);
			} catch {}
			assert.deepEqual(planFrom({ nodes, edges }), tree, JSON.stringify({ nodes, edges }));
			if (tree) good++;
		}
		assert.ok(good > 100 && good < 550, String(good));
	});
	it("40 large plans with a fault at the end take little time", () => {
		const nodes = Array.from({ length: SYNC_LIMITS.planSteps }, (_, i) => ({ id: `s${i}`, title: "t" }));
		const edges: { from: string; to: string }[] = [];
		for (let d = 1; edges.length < SYNC_LIMITS.planEdges - 1; d++) for (let i = 0; i + d < nodes.length && edges.length < SYNC_LIMITS.planEdges - 1; i++) edges.push({ from: `s${i}`, to: `s${i + d}` });
		edges.push({ from: `s${nodes.length - 1}`, to: "s0" });
		const wire = received([user("m"), ...Array.from({ length: 40 }, (_, i) => result(`p${i}`, "c", "plan_init", "x", { details: { ok: true, tree: { nodes, edges } } }))]);
		const family = merge(wire);
		assert.equal(family.versions[0]!.tree, undefined);
		within(2500, () => settleFamily(family, clock()));
	});
});

describe("the arguments that the app shows", () => {
	it("are the same as the ones of `simplifyChains` for random graphs with no circle", () => {
		let hidden = 0;
		for (let seed = 0; seed < 600; seed++) {
			const { below, chance } = random(seed);
			const lines = Array.from({ length: 2 + below(14) }, (_, i) => {
				const conclusion = 1 + below(7);
				const premises = [...new Set(Array.from({ length: 1 + below(3) }, () => below(conclusion)))];
				return argument(i, premises, conclusion, iso(chance(0.5) ? 1 : 1 + below(5)));
			});
			const shown = shownArguments(lines);
			assert.deepEqual(shown, simplifyChains(lines), `seed ${seed}`);
			hidden += lines.length - shown.length;
		}
		assert.ok(hidden > 300, String(hidden));
	});
	it("a circle hides no conclusion", () => {
		for (let seed = 0; seed < 600; seed++) {
			const { below } = random(seed);
			const lines = Array.from({ length: 2 + below(14) }, (_, i) => argument(i, [below(6)], 6 + below(2) - below(7)));
			const shown = shownArguments(lines);
			assert.deepEqual(new Set(shown.map((line) => line.conclusion)), new Set(lines.map((line) => line.conclusion)), `seed ${seed}`);
			assert.deepEqual(shownArguments([...lines].reverse()).map((line) => line.id).sort(), shown.map((line) => line.id).sort(), `seed ${seed}`);
		}
	});
	it("over the work limit, it shows all arguments", () => {
		const lines = [argument(1, [1], 2), argument(2, [1, 3], 2)];
		assert.equal(shownArguments(lines).length, 1);
		assert.equal(shownArguments(lines, 2), lines);
		// Also when an earlier conclusion had time for its check.
		const more = [...lines, argument(3, [1], 5), argument(4, [1, 3], 5)];
		assert.deepEqual([shownArguments(more).length, shownArguments(more, 4)], [2, more]);
	});
	it("one conclusion with 10,000 arguments, and a path of 100,000, take little time and no deep call", () => {
		const wide: GraphChain[] = [];
		for (let i = 1; i < 100; i++) wide.push(argument(i, [i - 1], i));
		for (let i = 0; i < 10_000; i++) wide.push(argument(1000 + i, [99], 1000 + i), argument(20_000 + i, [1000 + i], 200_000));
		within(4000, () => shownArguments(wide));
		const long = Array.from({ length: 50_000 }, (_, i) => [argument(2 * i, [i], i + 1), argument(2 * i + 1, i === 0 ? [0, 900_000] : [i - 1, i], i + 1)]).flat();
		within(4000, () => graphView({ nodes: [], chains: long }, () => undefined));
	});
});

describe("two honest paths that join", () => {
	/** 300 and then 250 arguments in one line. The old limit of the merge was 500. */
	it("all arguments arrive, in each order", () => {
		const nodes = Array.from({ length: 551 }, (_, i) => ({ id: idea(i), name: `n${i}`, statement: "s", aliases: [], createdAt: iso(1), provenance: [{ chatId: L, messageId: "m" }] }));
		const all = Array.from({ length: 550 }, (_, i) => argument(i, [i], i + 1));
		const family = newFamily(L, [version([user("m")])]);
		const parts = [all.slice(0, 300), all.slice(300)] as const;
		for (const [mine, theirs] of [parts, [parts[1], parts[0]]] as const) {
			const raw = sent({ nodes, chains: theirs, coverage: [], checkpoints: [], notes: [] });
			const { lines, skipped } = receiveGraph(raw, { lines: { nodes, chains: [...mine], coverage: [], checkpoints: [] }, notes: [] }, { ...arrival, familyOf: () => family, removed: { ids: [], notes: [] } });
			assert.deepEqual([lines.chains.length, skipped.length], [550, 0]);
			assert.equal(graphView(lines, () => family).chains.length, 550);
		}
	});
});

describe("many versions with many side chats", () => {
	it("the merge takes little time", () => {
		const forks = (n: number) => Array.from({ length: 40 }, (_, i) => version([user("a"), user(`${n}-${i}`)], { sideChats: Array.from({ length: 100 }, (_x, k) => thread(`t${n}-${i}-${k}`, "a", ["1"])) }));
		const body = [0, 1].map((n) => parseFamily(sent({ versions: forks(n), deletes: [] }), L, "phone"));
		within(4000, () => {
			let family = newFamily(L, [version([user("a")])]);
			for (const received of [...body, ...body]) family = mergeFamily(L, family, received, { from: "phone", carrier: "bad", now: NOW }, () => []).family;
			assert.equal(family.versions[0]!.sideChats.length, 2 * SYNC_LIMITS.sideChats);
		});
	});
});

describe("the number of values", () => {
	it("a small body with too many values is refused before the work starts", () => {
		const many = Array(SYNC_LIMITS.jsonValues + 1).fill(0);
		assert.throws(() => parseFamily({ versions: [{ x: many }], deletes: [] }, L, "phone"), { code: "too-many" });
		assert.throws(() => parseGraph({ nodes: [], x: many }, "phone"), { code: "too-many" });
	});
	it("the largest graph of the learner has fewer values", () => {
		const line = { ...argument(1, [1, 2, 3], 4) };
		const chains = Array.from({ length: SYNC_LIMITS.graphLines }, () => line);
		assert.equal(parseGraph({ nodes: [], chains, coverage: [], checkpoints: [], notes: [] }, "phone").graph.chains.length, chains.length);
	});
	it("a practice with 5,000 results takes little time", () => {
		const calls = Array.from({ length: 2400 }, (_, i) => call(`c${i}`, i % 2 ? "conclude" : "problem", i % 2 ? { outcome: "solved" } : { step: "s", statement: "p" }));
		const messages = [reply("a", calls, "toolUse"), ...calls.map((c, i) => result(`r${i}`, c.id, c.name, "ok"))];
		const family = merge(received(messages, { kind: "practice", practiceSource: { lessonChatId: L, stepIds: ["s"] } }));
		within(2500, () => newReviewLines([], family, { now: NOW, device: "p", familyIdOf: (name) => name }));
	});
});

describe("a bad picture", () => {
	const picture = (extra: object) => ({ type: "image", mimeType: "image/png", ...extra });
	const read = (details: object) => result("z", "c", "read", "x", { details });
	it("bytes in a free field refuse the lesson", () => {
		for (const details of [picture({ data: "%%%", mimeType: "text/html" }), { a: [picture({ data: "AAAA" })] }]) assert.throws(() => received([user("m"), read(details)]), { code: "shape" });
	});
	it("an own picture that is not base64 does not stop the hash and does not travel", () => {
		const own = version([user("m"), read({ images: [picture({ data: "%%%" })] })]);
		assert.equal(messagesHash(own.messages).length, 64);
		assert.equal(JSON.stringify(wireVersion(own, "computer")).includes("%%%"), false);
		assert.deepEqual(detachImages(picture({ data: "%%%" })), picture({ data: "" }));
	});
	it("the store gets only ids of pictures, and only for the places with pictures", () => {
		const asked: string[] = [];
		const store = (name: string) => (asked.push(name), btoa("SECRET"));
		const good = imageIdOf(btoa("x"));
		const details = { sha256: good, ...picture({ sha256: "../../../auth.json" }), images: { answer: [picture({ sha256: "../auth.json" }), picture({ sha256: good, mimeType: "text/html" }), picture({ sha256: good })] } };
		const input = { ...reply("a", [call("c", "read", { x: picture({ sha256: good }) })]) };
		const [first, second] = [attachImages(read(details), store), attachImages(input, store)];
		assert.deepEqual(asked, [good]);
		assert.equal(JSON.stringify(first).split(btoa("SECRET")).length, 2);
		assert.deepEqual(second, input);
	});
});

describe("a folder of this device", () => {
	const wire = (message: LhMessage) => JSON.stringify(wireVersion(version([message]), "computer"));
	it("the folder of a picture or a PDF does not travel", () => {
		for (const folder of ["/Users/name/Secret/", "C:\\Users\\name\\Secret\\", "~/Secret/", "\\\\server\\Secret\\"]) {
			const file = { path: `${folder}a.png` };
			for (const details of [file, { result: file }, { result: { image: file } }]) {
				const text = wire(result("a", "c", "read", "x", { details }));
				assert.equal(text.includes("Secret"), false, text);
				assert.equal(text.includes('"path":"a.png"'), true, text);
			}
		}
	});
	it("a path in the lesson folder stays, and the own message does not change", () => {
		assert.equal(wire(result("a", "c", "read", "x", { details: { path: "notes/a.png" } })).includes("notes/a.png"), true);
		const own = result("a", "c", "read", "x", { details: { path: "/Users/name/a.png" } });
		wire(own);
		assert.deepEqual(own, result("a", "c", "read", "x", { details: { path: "/Users/name/a.png" } }));
	});
});

describe("the folders", () => {
	const organization = (parents: readonly (number | null)[]): SourceOrganization => ({
		version: 1,
		folders: parents.map((parent, n) => ({ id: `f${n}`, name: "x", parentId: parent === null ? null : `f${parent}`, createdAt: iso(1) })),
		placements: {},
	});
	it("10,000 folders, each one in the one before it, in both orders", () => {
		const deep = organization(Array.from({ length: 10_000 }, (_, n) => (n === 0 ? null : n - 1)));
		const back = { ...deep, folders: deep.folders.toReversed() };
		within(500, () => {
			assert.equal(parseSourceOrganization(deep), deep);
			assert.equal(parseSourceOrganization(back), back);
		});
	});
	it("refuses the same circles and missing parents as the check of one move", () => {
		let good = 0;
		for (let seed = 0; seed < 1_000; seed++) {
			const { below, chance } = random(seed);
			const n = 1 + below(6);
			const state = organization(Array.from({ length: n }, () => (chance(0.4) ? null : below(n + (chance(0.1) ? 1 : 0)))));
			const isGood = state.folders.every((folder) => canMoveFolder(state, folder.id, folder.parentId));
			if (isGood) good++;
			if (isGood) assert.equal(parseSourceOrganization(state), state);
			else assert.throws(() => parseSourceOrganization(state), /Its data is invalid/, JSON.stringify(state.folders));
		}
		assert.ok(good > 100 && good < 900, String(good));
	});
});
