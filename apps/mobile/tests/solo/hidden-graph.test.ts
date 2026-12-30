/**
 * A graph update on this phone after a delete with the ideas (ADR 0005, sections
 * 4 and 6): no model reads a hidden idea, and no visible argument is erased.
 */
import type { GraphChain, GraphNode } from "@/lib/shared";

import { makeTestStore } from "../helpers/local-store";
import { call, say, type Scripted } from "../helpers/scripted-engine";
import { soloApp } from "../helpers/solo-app";
import { users } from "../helpers/sync-records";

let store: ReturnType<typeof makeTestStore>;
beforeEach(() => {
	store = makeTestStore();
	for (const level of ["warn", "error", "info"] as const)
		jest.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
	jest.restoreAllMocks();
	store.close();
});

const at = "2026-11-01T00:00:00.000Z";
const from = (chatId: string, messageId: string) => ({
	createdAt: at,
	provenance: [{ chatId, messageId, at }],
});
const idea = (id: string, chatId: string, messageId: string, name = id) =>
	({
		...{ id, name, statement: `Secret of ${name}`, aliases: [] },
		...from(chatId, messageId),
	}) as unknown as GraphNode;
const argument = (id: string, premise: string, conclusion: string, chat: string, m: string) =>
	({ id, premises: [premise], conclusion, ...from(chat, m) }) as unknown as GraphChain;

function lesson(title: string, message: string): string {
	const { id } = store.chats.createChat(title);
	store.chats.saveMessages(id, users(message));
	return id;
}

/** One turn of a new lesson, and the graph update that follows it. */
async function learnMore(name: string, review: Scripted[]) {
	const findings: Scripted = (context) => {
		const messageId = /TEACHER \[(msg_[^\]]+)\]/.exec(JSON.stringify(context))![1];
		const found = { id: "p1", name, statement: `About ${name}.`, messageId };
		return [call("submit_findings", { propositions: [found], chains: [] })];
	};
	const { id } = store.chats.createChat("Fresh");
	const a = soloApp(store, [[say(`About ${name}.`)], findings, ...review], {
		limits: { graph: 1, context: 150_000 },
	});
	await a.send(id, { type: "text", text: "Teach me" });
	await a.settled(id);
	for (let i = 0; i < 500; i++) {
		const { runs } = await a.read<{ runs: unknown[] }>("/api/graph/status");
		if (runs.length === 0) break;
		await new Promise((done) => setTimeout(done, 2));
	}
	expect(a.replies).toHaveLength(0);
	return a;
}
const shownNames = () => (store.sync.graph.view()?.nodes ?? []).map((n) => n.name);

it("an argument that the learner kept stays, also after a restore and a second delete", async () => {
	const keep = lesson("Keep", "k");
	const gone = lesson("Gone", "g");
	for (const id of ["x", "z"]) store.graph.appendNode(idea(id, keep, "k"));
	store.graph.appendNode(idea("y", gone, "g"));
	store.graph.appendChain(argument("hidden1", "x", "y", gone, "g"));
	store.graph.appendChain(argument("hidden2", "y", "z", gone, "g"));
	store.graph.appendChain({
		...argument("kept", "x", "z", keep, "k"),
		createdAt: "2026-11-02T00:00:00.000Z",
	});
	const all = () => store.graph.readChains().map((c) => c.id);
	const shown = () => store.sync.graph.view()!.chains.map((c) => c.id);
	const remove = async () =>
		expect((await soloApp(store).remove(gone, "delete-nodes")).status).toBe(200);
	const review: Scripted[] = [[call("submit_review", { links: [] })]];

	await remove();
	expect(shown()).toEqual(["kept"]);
	await learnMore("Iron", review);
	expect(shownNames()).toContain("Iron");
	expect(shown()).toEqual(["kept"]);
	expect(all()).toEqual(["hidden1", "hidden2", "kept"]);

	store.sync.families.restore(store.sync.families.trash());
	await learnMore("Copper", [[call("submit_review", { links: [] })]]);
	expect(shown()).toEqual(["hidden1", "hidden2"]);
	expect(all()).toEqual(["hidden1", "hidden2", "kept"]);
	await remove();
	expect(shown()).toEqual(["kept"]);
});

it("no model of a graph update reads a hidden idea, and no idea comes back", async () => {
	const gone = lesson("Gone", "g");
	store.graph.appendNode(idea("hidden", gone, "g", "Tidal pull diary"));
	expect((await soloApp(store).remove(gone, "delete-nodes")).status).toBe(200);
	const a = await learnMore("Tidal pull", [
		[call("find_candidates", { query: "tidal pull diary" })],
		[call("submit_review", { links: [] })],
	]);
	// The teacher, the extractor, and the auditor two times.
	expect(a.contexts).toHaveLength(4);
	expect(JSON.stringify(a.contexts)).toContain("find_candidates");
	expect(JSON.stringify(a.contexts)).not.toMatch(/Secret of/);
	expect(shownNames()).toEqual(["Tidal pull"]);
	// The hidden idea is still in the store, for a restore.
	expect(store.graph.readNodes().map((n) => n.id)).toContain("hidden");
});

it("a link to an idea that a delete hides during the review makes a new idea", async () => {
	const gone = lesson("Gone", "g");
	store.graph.appendNode(idea("y", gone, "g", "Old name"));
	const review: Scripted = async (context) => {
		expect(JSON.stringify(context)).toContain("Secret of Old name");
		expect((await soloApp(store).remove(gone, "delete-nodes")).status).toBe(200);
		return [call("submit_review", { links: [{ id: "p1", linkTo: "y" }] })];
	};
	await learnMore("Old name again", [review]);
	expect(shownNames()).toEqual(["Old name again"]);
	expect(store.graph.readNodes().filter((n) => n.id === "y")).toHaveLength(1);
});
