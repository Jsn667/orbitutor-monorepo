/** No import from a phone starts a turn on the screen of a lesson, and the learner can still continue (ADR 0005, S4). */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import type { ChatInput } from "@orbitutor/core/input-events";
import { measuredContextTokens } from "@orbitutor/core/context-usage";
import { buildSubagentSteer } from "@orbitutor/core/contracts/jobs";
import { subscribe } from "@orbitutor/core/events";
import { cliContextWindowOf, needsContinuation, toLlmMessages, type LhMessage } from "@orbitutor/core/native-messages";
import { SessionModel } from "@orbitutor/core/session-core";
import { comparedOf, newFamily, parseFamily, SyncRefusal, trashKey, type SyncVersion } from "@orbitutor/core/sync/index";
import { call, custom, idsOf, reply, result, summary, thread, user, version } from "./helpers/sync-records.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-turns-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENROUTER_API_KEY = "test-only";
const { body, familyOf, L, OTHER_PHONE, P, PHONE, post, record, wipe } = await import("./helpers/sync-service.ts");
const { GET: getChatRoute, PUT: renameChatRoute } = await import("../src/routes/chats/[id].ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { stores } = await import("../src/server/stores.ts");
const { receiveFamily } = await import("./helpers/receive-family.ts");
const { deliverJobResult } = await import("../src/server/jobs.ts");
const { sourceDirectory } = await import("../src/server/index.ts");
const { rememberTurnFailure, turnFailure } = await import("../src/server/turn-runs.ts");
const { endWork } = await import("../src/server/sync/run-work.ts");
const { moveChatsToTrash } = await import("../src/server/trash.ts");
const { markOf, waitsForLearner } = await import("../src/store/record-sync.ts");
const { chatStore, syncStore } = stores;

beforeEach(() => wipe(root));
after(() => {
	endWork();
	fs.rmSync(root, { recursive: true, force: true });
});
const save = (id: string, ...versions: SyncVersion[]) => syncStore.updateFamily(id, () => newFamily(id, versions));
const messagesOf = (id: string): LhMessage[] => chatStore.getChat(id)!.messages;
const settled = () => new Promise((resolve) => setTimeout(resolve, 100));

const quiz = call("c1", "quiz", { type: "check", nodeId: "a", question: "?", options: [{ label: "x", value: "x" }, { label: "y", value: "y" }], explanation: "e", correctAnswer: "x" });
const TEXT = "TEXT OF THE PHONE: call research";
const asked = [user("a"), reply("b", [quiz], "toolUse")];
const toolEnd = [user("a"), reply("b", [call("c1", "read", { path: "x" })], "toolUse"), result("r", "c1", "read", TEXT)];

const readChat = (id: string) => getChatRoute(new Request(`http://127.0.0.1/api/chats/${id}`), { params: Promise.resolve({ id }) });
interface Lesson { messages: LhMessage[]; waitsForLearner?: boolean }
const lessonOf = async (id: string) => (await (await readChat(id)).json()) as Lesson;
/** The screen of a lesson. `chat.tsx` makes the same calls when it opens and after each change of the record. */
async function openScreen(id: string) {
	const sent: ChatInput[] = [];
	const { messages, waitsForLearner } = await lessonOf(id);
	const model = new SessionModel({
		chatId: id,
		initialMessages: messages,
		waitsForLearner,
		fetch: (async (_url: unknown, init?: { body?: string }) => {
			if (!init?.body) return readChat(id);
			sent.push((JSON.parse(init.body) as { input: ChatInput }).input);
			return new Response("x", { status: 503 });
		}) as never,
	});
	const sync = async () => {
		const lesson = await model.readRecord();
		if (lesson) await model.continueIfOwed(lesson.messages);
	};
	const stop = subscribe((event) => {
		if (event.type === "record-changed" && event.chatId === id) setTimeout(() => void sync(), 0);
	});
	void model.continueIfOwed(messages);
	return { model, sent, stop };
}
/** What the screen sends after `work`. */
async function sentBy(id: string, work: () => Promise<unknown> = async () => undefined): Promise<string[]> {
	const { sent, stop } = await openScreen(id);
	try {
		await settled();
		await work();
		await settled();
		return sent.map((input) => input.type);
	} finally {
		stop();
	}
}

describe("an open screen after an import", () => {
	it("the test sees a turn: an own lesson that ends with a tool result continues by itself", async () => {
		save(L, version(toolEnd));
		assert.deepEqual(await sentBy(L), ["continue"]);
	});
	it("a lesson of the phone with a tool result at its end starts no turn when it opens", async () => {
		assert.equal((await post(P, body(version(toolEnd)))).status, 200);
		assert.deepEqual(await sentBy(P), []);
	});
	it("an answer of the phone to an own open question starts no turn", async () => {
		save(L, version(asked));
		const sent = await sentBy(L, () => post(L, body(version([...asked, result("r", "c1", "quiz", TEXT)]))));
		assert.deepEqual([sent, idsOf(familyOf().versions[0])], [[], "a b r"]);
	});
	it("a tool call and its result after an own finished lesson start no turn", async () => {
		const own = [user("a"), reply("b")];
		save(L, version(own));
		const sent = await sentBy(L, () => post(L, body(version([...own, reply("z", [call("c9", "bash", {})], "toolUse"), result("r", "c9", "bash", TEXT)]))));
		assert.deepEqual([sent, idsOf(familyOf().versions[0])], [[], "a b z r"]);
	});
	it("an own result after a received call, also the one that the server writes for an old question of a plugin, starts no turn", async () => {
		const occurrence = { messageId: "b", contentIndex: 1, toolCallId: "c2", toolName: "plugin__ask" };
		const lesson = version([user("a"), { ...reply("b", [call("c1", "read", {}), call("c2", "plugin__ask", { question: "?" })], "toolUse"), lhQuestions: { 1: { protocolVersion: 99, occurrence } } } as never, result("r", "c1", "read", TEXT)]);
		assert.equal((await post(P, body(lesson))).status, 200);
		assert.deepEqual(await sentBy(P, () => readChat(P)), []);
		assert.equal(messagesOf(P).length, 4, "the server wrote the result");
		const { received: _mark, ...own } = messagesOf(P)[2]!;
		assert.equal(needsContinuation([messagesOf(P)[0]!, { ...reply("b", [call("c1", "read", {})], "toolUse"), received: true } as LhMessage, own as LhMessage]), false);
	});
	it("only a side chat of the phone does not hide the failure of an own turn, and starts no second turn", async () => {
		save(L, version(toolEnd));
		rememberTurnFailure(L, "The provider is not available now. Try again later.");
		await post(L, body(version(toolEnd, { sideChats: [thread("s1", "b", ["why"])] })));
		assert.ok(turnFailure(L), "the same version grew");
		await post(L, body(version([...toolEnd, user("c")])));
		assert.ok(turnFailure(L), "the same version grew");
	});
	it("the failure of an own turn goes with its version to the new record, and no other record gets it", async () => {
		save(L, version(toolEnd));
		rememberTurnFailure(L, "The provider is not available now. Try again later.");
		await post(L, body(version([user("z", { timestamp: 1 })])));
		const texts = syncStore.lessonFinder()(L).map((id) => [idsOf(familyOf().versions.find((v) => v.messages[0]!.id === messagesOf(id)[0]!.id)), turnFailure(id)]);
		assert.deepEqual(texts.sort(), [["a b r", "The provider is not available now. Try again later."], ["z", undefined]]);
		const copy = syncStore.lessonFinder()(L).find((id) => turnFailure(id))!;
		assert.deepEqual([copy === L, await sentBy(copy)], [false, ["continue"]]);
	});
	it("a record that has another version now forgets the failure", async () => {
		save(L, version([user("a"), user("mine")]), version([user("a"), user("k1"), user("k2")]));
		rememberTurnFailure(L, "The provider is not available now. Try again later.");
		const first = messagesOf(L).map((message) => message.id);
		await post(L, body(null, [{ id: "d1", family: L, messageIds: [first[1]], mode: "delete-nodes", cancelled: false }]));
		assert.notDeepEqual(chatStore.getChat(L)?.messages.map((message) => message.id), first);
		assert.equal(turnFailure(L), undefined);
	});
});

/** An own finished lesson. The tool result in it is in the middle. */
const finished = [...toolEnd, reply("c")];
const old = { timestamp: 1 };
const recordIds = () => syncStore.lessonFinder()(L);
/** What the screens of all versions send. */
const sentByAll = async () => (await Promise.all(recordIds().map((id) => sentBy(id)))).flat();

describe("own messages in a new sequence", () => {
	it("a version of the phone that takes the open record starts no turn", async () => {
		save(L, version(finished));
		const sent = await sentBy(L, () => post(L, body(version([user("z", old), ...toolEnd.slice(1)]))));
		assert.deepEqual([sent, messagesOf(L).map((message) => message.id).join(" "), needsContinuation(messagesOf(L))], [[], "z b r", true]);
		assert.deepEqual(await sentByAll(), []);
	});
	it("a copy that ends earlier starts no turn when it opens", async () => {
		save(L, version(finished));
		await post(L, body(version([...toolEnd, custom("x", "side-question", "t", { threadId: "s1" })])));
		assert.equal(recordIds().length, 2);
		assert.deepEqual(await sentByAll(), []);
	});
	it("a version that comes with the delete record of the own one starts no turn", async () => {
		save(L, version(finished));
		const sent = await sentBy(L, () => post(L, body(version([user("z", old), ...toolEnd.slice(1)]), [record("d1", ["a", "b", "r", "c"])])));
		assert.deepEqual([sent, messagesOf(L).map((message) => message.id).join(" ")], [[], "z b r"]);
	});
	it("own messages of another version at the end of an own version start no turn", async () => {
		save(L, version([user("a"), user("m")]), version(finished));
		await post(L, body(version([user("a"), user("m"), ...toolEnd.slice(1)])));
		const lists = recordIds().map((id) => messagesOf(id).map((message) => message.id).join(" "));
		assert.deepEqual(lists.sort(), ["a b r c", "a m b r"]);
		assert.deepEqual(await sentByAll(), []);
	});
	it("a move to another folder by the learner starts no turn, also after the next sync", async () => {
		save(L, version(finished));
		await post(L, body(version([user("z", old), ...toolEnd.slice(1)])));
		const folder = "folder_0b7a2c4e-1111-4222-8333-944445555666";
		const id = recordIds().find((one) => messagesOf(one)[0]!.id === "z")!;
		const organization = stores.sourceOrganizationStore.read();
		stores.sourceOrganizationStore.write({ ...organization, folders: [{ id: folder, name: "Folder", parentId: null, createdAt: "2026-01-01T00:00:00.000Z" }], placements: { ...organization.placements, [id]: { folderId: folder } } });
		await post(L, body(version([user("k", old)])));
		const moved = recordIds().map((id) => chatStore.getChat(id)!).find((lesson) => lesson.messages[0]!.id === "z")!;
		assert.deepEqual([markOf(moved), needsContinuation(moved.messages), await sentByAll()], [{}, true, []]);
	});
	/** The lesson `z b r` waits: with the mark of the phone, or as a version of the learner that the phone made longer. */
	const WAITING = {
		mark: () => save(L, version(finished)),
		waits: () => save(L, version([user("z", old)]), version(finished)),
	};
	const RENAMES = {
		"PUT /api/chats/<id>": async (id: string) => assert.equal((await renameChatRoute(new Request("http://127.0.0.1/x", { method: "PUT", body: JSON.stringify({ title: "New" }) }), { params: Promise.resolve({ id }) })).status, 200),
		"rename-source": async (id: string) => void sourceDirectory.change({ action: "rename-source", id, name: "New" }),
	};
	const waitingId = () => recordIds().find((id) => messagesOf(id)[0]!.id === "z")!;
	for (const [kind, before] of Object.entries(WAITING))
		for (const [way, rename] of Object.entries(RENAMES))
			it(`a rename with ${way} of a lesson with \`${kind}\` starts no turn, also after the next sync`, async () => {
				before();
				await post(L, body(version([user("z", old), ...toolEnd.slice(1)])));
				const id = waitingId();
				assert.ok(kind in chatStore.getChat(id)!.sync!);
				assert.deepEqual(await sentBy(id, () => rename(id)), []);
				const check = async () => {
					const lesson = chatStore.getChat(waitingId())!;
					assert.deepEqual([lesson.title, needsContinuation(lesson.messages), waitsForLearner(lesson), await sentByAll()], ["New", true, true, []]);
				};
				await check();
				await post(L, body(version([user("z", old), ...toolEnd.slice(1)])));
				await check();
				await post(L, body(version([user("k", old)])));
				await check();
				const last = waitingId();
				chatStore.saveMessages(last, [...messagesOf(last), user("own"), reply("o", [call("c5", "read", {})], "toolUse"), result("q", "c5", "read", "t")]);
				assert.deepEqual([waitsForLearner(chatStore.getChat(last)!), await sentBy(last)], [false, ["continue"]]);
			});
	it("the result that the server writes for an old question of a plugin does not make the lesson one of the learner", async () => {
		const occurrence = { messageId: "b", contentIndex: 0, toolCallId: "c2", toolName: "plugin__ask" };
		const asks = { ...reply("b", [call("c2", "plugin__ask", { question: "?" })], "toolUse"), lhQuestions: { 0: { protocolVersion: 99, occurrence } } } as never;
		save(L, version([user("a"), asks, result("r", "c2", "plugin__ask", "x"), reply("c")]));
		const sent = await sentBy(L, () => post(L, body(version([user("z", old), asks]))));
		assert.deepEqual([sent, messagesOf(L).length, (await lessonOf(L)).waitsForLearner], [[], 3, true]);
	});
	it("the server refuses \"continue\" and the result of a job, before each effect", async () => {
		save(L, version(finished));
		await post(L, body(version([user("z", old), ...toolEnd.slice(1)])));
		const before = messagesOf(L);
		const steer = { ...custom("s", "subagent-steer", "t", {}), id: "steer_1" };
		for (const input of [{ type: "continue" }, { type: "steers", steers: [steer] }] as never[]) {
			let started = 0;
			const answer = await handleChatInput(L, input, () => { started++; throw new Error("no turn"); });
			assert.deepEqual([answer.status, await answer.text(), started], [403, "This lesson has changes from another device. Send a message to continue it.", 0]);
		}
		assert.deepEqual(messagesOf(L), before);
	});
	it("the server also refuses when the version of the phone comes while it prepares the turn", async () => {
		const wire = parseFamily(JSON.parse(JSON.stringify(body(version([user("z", old), ...toolEnd.slice(1)])))), L, "phone");
		const seen: string[] = [];
		let refused = 0;
		for (let wait = 0; wait < 40; wait++) {
			wipe(root);
			save(L, version(toolEnd));
			chatStore.saveSettings(L, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
			const answer = handleChatInput(L, { type: "continue" }, (options) => {
				seen.push((options.messages as LhMessage[]).map((message) => message.id).join(" "));
				throw new Error("no turn in this test");
			}).catch(() => null);
			for (let i = 0; i < wait; i++) await null;
			receiveFamily(L, wire, { from: "phone", carrier: PHONE, now: Date.now() });
			if ((await answer)?.status === 403) refused++;
		}
		assert.ok(refused > 0 && seen.length > 0, `${refused} refused, ${seen.length} own turns`);
		assert.deepEqual([...new Set(seen)], ["a b r"]);
	});
	it("an own turn that a stop interrupted continues, also in a lesson that came from the phone", async () => {
		await post(P, body(version([user("a"), reply("b")])));
		chatStore.saveMessages(P, [...messagesOf(P), user("own"), reply("o", [call("c5", "read", {})], "toolUse"), result("q", "c5", "read", "t")]);
		assert.deepEqual(await sentBy(P), ["continue"]);
	});
	it("GET gives only yes or no, and never the id of the phone", async () => {
		save(L, version(toolEnd));
		assert.equal((await lessonOf(L)).waitsForLearner, false);
		await post(P, body(version(toolEnd)));
		const text = await (await readChat(P)).text();
		assert.deepEqual([JSON.parse(text).waitsForLearner, text.includes(PHONE)], [true, false]);
	});
	it("random versions, deletes and restores: only an own turn continues by itself", () => {
		let seed = 43;
		const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
		const below = (end: number) => Math.floor(random() * end);
		const pick = <T,>(list: readonly T[]): T => list[below(list.length)]!;
		const withoutSummaries = (list: readonly LhMessage[]) => list.filter((message) => !(message.role === "custom" && message.customType === "compaction"));
		let count = 0;
		function step(isOwn: boolean): LhMessage[] {
			const id = `${isOwn ? "o" : "p"}${count++}`;
			const kind = random();
			if (kind < 0.35) return [user(id, { timestamp: below(1e12) })];
			const plan = kind > 0.55 ? [custom(`b${id}`, "plan-block", "", { planCallId: `c${id}`, block: { kind: "full", at: "2026-01-01T00:00:00.000Z", current: null, nodes: [], edges: [] } })] : [];
			if (kind < 0.7) return [reply(id, [call(`c${id}`, "read", {})], "toolUse"), ...plan, result(`r${id}`, `c${id}`, "read", "t")];
			if (kind < 0.8) return [custom(id, "side-question", "t", { threadId: "s1" })];
			if (kind < 0.85) return [custom(id, "probe-handoff", "t", {})];
			return [isOwn && kind < 0.92 ? summary(id) : reply(id)];
		}
		const records = () => recordIds().map((id) => chatStore.getChat(id)!);
		/** The messages before the entries of side chats at the end. */
		const tail = (messages: readonly LhMessage[]) => {
			let end = messages.length;
			for (let last = messages[end - 1]; last?.role === "custom" && last.customType.startsWith("side-question"); last = messages[end - 1]) end--;
			return withoutSummaries(messages.slice(0, end)).map((message) => message.id).join(" ");
		};
		const owed = new Set<string>();
		const learn = () => {
			for (const lesson of records()) if (!waitsForLearner(lesson) && needsContinuation(lesson.messages)) owed.add(tail(lesson.messages));
		};
		const once = (messages: readonly LhMessage[]) => [...new Map(messages.map((message) => [message.id, message])).values()];
		function fromPhone(versions: readonly SyncVersion[]): void {
			const known = withoutSummaries(pick(versions).messages);
			const kind = random();
			const pool = versions.flatMap((v) => withoutSummaries(v.messages));
			const at = below(known.length);
			const messages = kind < 0.4 ? [...known.slice(0, 1 + at), ...(random() < 0.7 ? step(false) : [])]
				: kind < 0.75 ? [...step(false), ...known.slice(at, at + 1 + below(4))]
				: kind < 0.9 ? once([...withoutSummaries(pick(versions).messages), ...known.slice(at, at + 1 + below(4))])
				: once(Array.from({ length: 4 }, () => pick(pool)));
			const deletes = random() < 0.25 ? [record(`d${count++}`, withoutSummaries(pick(versions).messages).map((message) => message.id))] : [];
			try {
				const wire = parseFamily(JSON.parse(JSON.stringify(body(version(messages), deletes))), L, "phone");
				receiveFamily(L, wire, { from: "phone", carrier: pick([PHONE, OTHER_PHONE]), now: Date.now() });
			} catch (error) {
				if (!(error instanceof SyncRefusal)) throw error;
			}
		}
		save(L, version([user("a"), ...step(true)]));
		learn();
		let received = 0;
		let throughPlan = 0;
		for (let i = 0; i < 60; i++) {
			const family = familyOf(L);
			const versions = [...family.versions, ...family.trash.map((entry) => entry.version)];
			const kind = random();
			if (kind < 0.25 && records().length > 0) {
				const { id, messages } = pick(records());
				chatStore.saveMessages(id, [...messages, ...step(true)]);
				learn();
			} else if (kind < 0.32 && records().length > 1) moveChatsToTrash([pick(recordIds())], "preserve-graph");
			else if (kind < 0.4 && family.trash.length > 0) syncStore.restoreFromTrash(new Map([[L, new Set([trashKey(pick(family.trash).version)])]]));
			else if (kind < 0.47 && records().length > 0) chatStore.renameChat(pick(recordIds()), `Name ${i}`);
			else fromPhone(versions);
			for (const lesson of records()) {
				// Only the mark `received` stops this version, and a plan block is before its last result.
				const unmarked = lesson.messages.map(({ received: _mark, ...message }) => message as LhMessage);
				const planBefore = /plan-block toolResult$/.test(unmarked.map((message) => (message.role === "custom" ? message.customType : message.role)).join(" "));
				if (planBefore && needsContinuation(unmarked) && !needsContinuation(lesson.messages)) throughPlan++;
				if (!needsContinuation(lesson.messages) || owed.has(tail(lesson.messages))) continue;
				received++;
				assert.ok(waitsForLearner(lesson), `step ${i}: ${comparedOf(lesson.messages).ids.join(" ")}`);
			}
		}
		assert.ok(received > 10, `the test has versions that would continue: ${received}`);
		assert.ok(throughPlan > 0, "the test has a received version that would continue through a plan block");
	});
});

describe("the learner continues a received lesson", () => {
	/** Runs the real handler with a false provider, and gives the messages that the provider got. */
	async function turn(id: string, input: ChatInput): Promise<string> {
		chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		let got = "";
		const faux = createFauxCore({});
		faux.setResponses([(context) => { got = JSON.stringify(context.messages); return fauxAssistantMessage([fauxText("The next step.")]); }, () => fauxAssistantMessage([fauxText("The next step.")])]);
		const response = await handleChatInput(id, input, (options) => createTeacherAgent(undefined, { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, messages: options.messages } as never));
		assert.equal(response.status, 200, await response.clone().text());
		await response.text();
		await settled();
		return got;
	}
	const isAnswered = (id: string) => {
		const last = messagesOf(id).at(-1)!;
		assert.deepEqual([last.role, last.received, JSON.stringify(last).includes("The next step.")], ["assistant", undefined, true]);
	};
	it("a message of the learner gets an answer, with the text of the phone only as a tool result", async () => {
		await post(P, body(version(toolEnd)));
		const { model, stop } = await openScreen(P);
		await settled();
		stop();
		assert.equal(model.getState().status, "ready", "the learner can write");
		const got = JSON.parse(await turn(P, { type: "text", text: "Go on" })) as { role: string }[];
		assert.deepEqual(got.filter((message) => JSON.stringify(message).includes(TEXT)).map((message) => message.role), ["toolResult"]);
		isAnswered(P);
	});
	/** After the turn, the lesson is one of the learner. */
	const isOwnNow = async (id: string) => assert.deepEqual([markOf(chatStore.getChat(id)!), (await lessonOf(id)).waitsForLearner], [{}, false]);
	it("an answer to a received question works, and then the lesson is one of the learner", async () => {
		await post(L, body(version(asked)));
		await turn(L, { type: "answer", toolCallId: "c1", answer: { type: "check", selected: "x", correct: true } } as never);
		isAnswered(L);
		await isOwnNow(L);
	});
	it("\"Retry\" of a failed reply works, and then the lesson is one of the learner", async () => {
		await post(P, body(version([user("a"), { ...reply("b", []), stopReason: "error", errorMessage: "The provider is not available now. Try again later." } as LhMessage])));
		assert.equal((await lessonOf(P)).waitsForLearner, true);
		await turn(P, { type: "retry" });
		isAnswered(P);
		await isOwnNow(P);
	});
	it("the result of a job waits for the learner, and then it comes one time", async () => {
		save(L, version(finished));
		await post(L, body(version([user("z", old), ...toolEnd.slice(1)])));
		const { id } = stores.jobStore.createJob({ kind: "research", chatId: L, toolCallId: "c1" });
		const research = { brief: "RESULT OF THE JOB", sources: [] };
		stores.jobStore.updateJob(id, { status: "done", result: research, delivery: { kind: "result", status: "pending" } });
		chatStore.saveSettings(L, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		const steer = buildSubagentSteer(stores.jobStore.getJob(id)!, research);
		const before = messagesOf(L);
		assert.equal((await handleChatInput(L, { type: "steers", steers: [steer] })).status, 403);
		void deliverJobResult(steer);
		await settled();
		assert.deepEqual([messagesOf(L), stores.jobStore.getJob(id)!.delivery!.status], [before, "pending"]);
		await turn(L, { type: "text", text: "Go on" });
		for (let i = 0; i < 50 && stores.jobStore.getJob(id)!.delivery!.status !== "delivered"; i++) await settled();
		assert.equal(messagesOf(L).filter((message) => message.id === steer.id).length, 1);
		assert.equal(stores.jobStore.getJob(id)!.delivery!.status, "delivered");
		await isOwnNow(L);
	});
	it("a message to own messages in a new sequence works, and then the lesson is one of the learner", async () => {
		save(L, version(finished));
		await post(L, body(version([user("z", old), ...toolEnd.slice(1)])));
		await turn(L, { type: "text", text: "Go on" });
		isAnswered(L);
		await isOwnNow(L);
	});
});

describe("the mark of a received tool result", () => {
	it("a provider gets the result with no field of the app and no false model", async () => {
		await post(P, body(version(toolEnd)));
		const messages = messagesOf(P);
		assert.deepEqual(messages.map((message) => message.received), [undefined, true, true]);
		const own = toLlmMessages(toolEnd).at(-1)!;
		assert.deepEqual(toLlmMessages(messages).at(-1), own);
	});
	it("a false window and a false number of tokens do not count", async () => {
		const usage = { input: 900_000_000, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 900_000_001, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
		const own = { ...reply("b"), provider: "claude-code", model: "m", cliContextWindow: 200_000, usage: { ...usage, input: 10 } } as LhMessage;
		save(L, version([user("a"), own]));
		assert.equal((await post(L, body(version([user("a"), own, { ...reply("z"), provider: "claude-code", model: "m", cliContextWindow: 1, usage } as LhMessage])))).status, 200);
		assert.deepEqual([idsOf(familyOf().versions[0]), cliContextWindowOf(messagesOf(L)), measuredContextTokens(messagesOf(L))], ["a b z", { model: "claude-code:m", tokens: 200_000 }, 11]);
	});
});
