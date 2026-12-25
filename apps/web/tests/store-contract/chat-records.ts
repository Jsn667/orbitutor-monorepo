/**
 * ChatStore record semantics (core/ports.ts ChatStore, as the fs adapter
 * defines them), run against every adapter. Every case reopens the store
 * before its final reads, so pg answers from Postgres, not only from memory.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { CURRENT_CHAT_VERSION } from "@orbitutor/core/contracts";
import type { ContractSession } from "./chat-job-plugin-harness.ts";

const user = (id: string, content: unknown) => ({ id, role: "user", content, timestamp: 1 }) as never;
const usage = (id: string) => ({ id, messageId: "m1", at: "2026-10-02T00:00:00.000Z", model: "x:y", steps: [] });
const extraction = (startedAt: number) => ({ startedAt, at: "2026-10-02T00:00:00.000Z", durationMs: 1, stages: { extractor: { model: "x:y", steps: [] }, auditor: { model: "x:y", steps: [] } } });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function snapshotOf(text: string) {
	const data = Buffer.from(text).toString("base64");
	return { id: createHash("sha256").update(Buffer.from(text)).digest("hex"), image: { mimeType: "image/png" as const, data, width: 3, height: 2 } };
}

export function chatRecordCases(open: () => Promise<ContractSession>): void {
	describe("chat records", () => {
		it("createChat stamps the current version, defaults the title and marks practice only", async () => {
			const s = await open();
			const teach = s.chatStore.createChat("  ");
			const practice = s.chatStore.createChat("Drill", "practice");
			assert.equal(teach.version, CURRENT_CHAT_VERSION);
			assert.equal(teach.title, "Untitled session");
			assert.equal("kind" in teach, false, "teach stays absent");
			assert.equal(practice.kind, "practice");
			await s.reopen();
			assert.deepEqual(s.chatStore.getChat(teach.id), teach);
			assert.deepEqual(s.chatStore.getChat(practice.id), practice);
		});

		it("createChat keeps the source of a practice from plan steps, and only there (slice L2)", async () => {
			const s = await open();
			const source = { lessonChatId: "chat_lesson", stepIds: ["pull", "bulges"] };
			const practice = s.chatStore.createChat("From steps", "practice", source);
			const teach = s.chatStore.createChat("Teach", undefined, source);
			source.stepIds.push("changed later by the caller");
			await s.reopen();
			const stored = s.chatStore.getChat(practice.id)!;
			assert.equal(stored.kind, "practice");
			assert.deepEqual(stored.practiceSource, { lessonChatId: "chat_lesson", stepIds: ["pull", "bulges"] });
			assert.equal("practiceSource" in s.chatStore.getChat(teach.id)!, false);
		});

		it("createChat keeps the problem limit of a warm-up, and adds none to other practices (slice L5)", async () => {
			const s = await open();
			const source = { lessonChatId: "chat_lesson", stepIds: ["pull"] };
			const warmUp = s.chatStore.createChat("Warm-up", "practice", { ...source, maxProblems: 3 });
			const practice = s.chatStore.createChat("From steps", "practice", source);
			await s.reopen();
			assert.deepEqual(s.chatStore.getChat(warmUp.id)!.practiceSource, { ...source, maxProblems: 3 });
			assert.deepEqual(s.chatStore.getChat(practice.id)!.practiceSource, source);
		});

		it("getChat replaces the provider's words in an older record, and the next write keeps it clean", async () => {
			const s = await open();
			const chat = s.chatStore.createChat("Refused key");
			const failed = (id: string, errorMessage: string) => ({ id, role: "assistant", content: [], stopReason: "error", errorMessage, diagnostics: [{ type: "x", error: { message: "sk-test-abcd1234" } }], timestamp: 2 }) as never;
			s.chatStore.saveMessages(chat.id, [user("m1", "my text"), failed("m2", '401: {"message":"Incorrect API key provided: sk-test-abcd1234"}'), failed("m3", '400: {"message":"Bad value sk-test-abcd1234"}'), failed("m4", "The model refused to complete the request")]);
			const reply = { id: "s1", role: "assistant" as const, text: "", at: "2026-10-02T00:00:00.000Z", error: "401 Unauthorized: The key abcd1234 is revoked" };
			s.chatStore.updateSideChats(chat.id, () => [{ id: "t1", anchor: {} as never, open: true, createdAt: reply.at, messages: [reply], contextSnapshot: [reply] }]);
			for (const title of ["Read", "Write"]) {
				await s.reopen();
				const record = s.chatStore.getChat(chat.id)!;
				assert.ok(!/abcd1234|diagnostics/.test(JSON.stringify(record)), title);
				assert.deepEqual(record.messages.map((m) => (m as { errorMessage?: string }).errorMessage), [
					undefined,
					"The provider refused your API key. Check it in Settings, Providers.",
					"The provider refused the request (error 400). Try again, or choose another model.",
					"The model refused to complete the request",
				]);
				assert.equal(record.sideChats?.[0]?.messages[0]?.error, "The provider refused your API key. Check it in Settings, Providers.");
				s.chatStore.renameChat(chat.id, title);
			}
		});

		it("getChat returns a fresh copy every time", async () => {
			const s = await open();
			const { id } = s.chatStore.createChat("Copies");
			s.chatStore.getChat(id)!.title = "mutated by a caller";
			assert.equal(s.chatStore.getChat(id)!.title, "Copies");
			assert.equal(s.chatStore.getChat("chat_missing"), null);
			assert.equal(s.chatStore.getChat("../escape"), null);
		});

		it("getLesson gives the title, the kind and the plan, and follows each change (slice L3)", async () => {
			const s = await open();
			const { id } = s.chatStore.createChat("Tides");
			const tree = { nodes: [{ id: "a", title: "A" }], edges: [], version: 1 } as never;
			assert.deepEqual(s.chatStore.getLesson(id), { id, title: "Tides" });
			s.chatStore.saveTree(id, tree);
			assert.deepEqual(s.chatStore.getLesson(id), { id, title: "Tides", tree });
			s.chatStore.renameChat(id, "Moon");
			s.chatStore.saveMessages(id, [user("m1", "hello")]);
			assert.deepEqual(s.chatStore.getLesson(id), { id, title: "Moon", tree });
			await s.reopen();
			assert.deepEqual(s.chatStore.getLesson(id), { id, title: "Moon", tree });
			const practice = s.chatStore.createChat("Drill", "practice");
			assert.deepEqual(s.chatStore.getLesson(practice.id), { id: practice.id, title: "Drill", kind: "practice" });
			s.chatStore.deleteChat(id);
			assert.equal(s.chatStore.getLesson(id), null);
			assert.equal(s.chatStore.getLesson("chat_missing"), null);
			assert.equal(s.chatStore.getLesson("../escape"), null);
		});

		it("saveMessages bumps updatedAt; rename, settings and tree do not", async () => {
			const s = await open();
			const chat = s.chatStore.createChat("Activity");
			await sleep(5);
			s.chatStore.renameChat(chat.id, "  ");
			s.chatStore.saveSettings(chat.id, { thinkingLevel: "low" } as never);
			s.chatStore.saveTree(chat.id, { nodes: [], edges: [], version: 1 });
			let stored = s.chatStore.getChat(chat.id)!;
			assert.equal(stored.updatedAt, chat.updatedAt);
			assert.equal(stored.title, "Untitled session");
			await sleep(5);
			s.chatStore.saveMessages(chat.id, [user("m1", "hello")]);
			await s.reopen();
			stored = s.chatStore.getChat(chat.id)!;
			assert.ok(stored.updatedAt > chat.updatedAt);
			assert.deepEqual(stored.messages, [user("m1", "hello")]);
			assert.deepEqual(stored.settings, { thinkingLevel: "low" });
			assert.deepEqual(stored.tree, { nodes: [], edges: [], version: 1 });
			assert.equal(stored.version, CURRENT_CHAT_VERSION);
		});

		it("usage appends are idempotent per turn id and per startedAt", async () => {
			const s = await open();
			const { id } = s.chatStore.createChat("Usage");
			s.chatStore.appendTurnUsage(id, usage("t1"));
			s.chatStore.appendTurnUsage(id, usage("t1"));
			s.chatStore.appendTurnUsage(id, usage("t2"));
			s.chatStore.appendExtractionUsage(id, extraction(1));
			s.chatStore.appendExtractionUsage(id, extraction(1));
			await s.reopen();
			const stored = s.chatStore.getChat(id)!;
			assert.deepEqual(stored.turns?.map((t) => t.id), ["t1", "t2"]);
			assert.deepEqual(stored.extractions?.map((e) => e.startedAt), [1]);
		});

		it("writes to an unknown chat throw; updateSideChats answers null", async () => {
			const s = await open();
			assert.throws(() => s.chatStore.saveMessages("chat_missing", []), /Chat not found/);
			assert.throws(() => s.chatStore.renameChat("chat_missing", "x"), /Chat not found/);
			assert.throws(() => s.chatStore.appendTurnUsage("chat_missing", usage("t")), /Chat not found/);
			assert.equal(s.chatStore.updateSideChats("chat_missing", (t) => t), null);
		});

		it("updateSideChats stores threads and removes the field when empty", async () => {
			const s = await open();
			const { id } = s.chatStore.createChat("Side");
			const thread = { id: "side_1", messages: [] } as never;
			assert.deepEqual(s.chatStore.updateSideChats(id, (threads) => [...threads, thread]), [thread]);
			await s.reopen();
			assert.deepEqual(s.chatStore.getChat(id)!.sideChats, [thread]);
			assert.deepEqual(s.chatStore.updateSideChats(id, () => []), []);
			await s.reopen();
			assert.equal("sideChats" in s.chatStore.getChat(id)!, false);
		});

		it("image snapshots: identity checked, saved once, kept byte-exact, not activity", async () => {
			const s = await open();
			const chat = s.chatStore.createChat("Pictures");
			const { id, image } = snapshotOf("pretend png bytes");
			assert.throws(() => s.chatStore.saveImageSnapshot(chat.id, "0".repeat(64), image), /identity/);
			s.chatStore.saveImageSnapshot(chat.id, id, image);
			s.chatStore.saveImageSnapshot(chat.id, id, { ...image, width: 99 });
			await s.reopen();
			const stored = s.chatStore.getChat(chat.id)!;
			assert.deepEqual(stored.imageSnapshots, { [id]: image });
			assert.equal(stored.updatedAt, chat.updatedAt);
		});

		it("inline message images survive exactly", async () => {
			const s = await open();
			const chat = s.chatStore.createChat("Inline");
			const image = { type: "image", data: Buffer.from("inline image").toString("base64"), mimeType: "image/jpeg" };
			const messages = [user("m1", [{ type: "text", text: "look" }, image, { ...image }]), user("m2", [{ type: "image", data: "lh-blob:not-a-ref", mimeType: "image/png" }])];
			s.chatStore.saveMessages(chat.id, messages);
			await s.reopen();
			assert.equal(JSON.stringify(s.chatStore.getChat(chat.id)!.messages), JSON.stringify(messages));
		});

		it("listChats: summaries newest activity first, normalized kind, no heavy fields", async () => {
			const s = await open();
			const older = s.chatStore.createChat("Older");
			await sleep(5);
			const newer = s.chatStore.createChat("Newer", "practice");
			s.chatStore.saveImageSnapshot(older.id, snapshotOf("x").id, snapshotOf("x").image);
			s.chatStore.appendTurnUsage(older.id, usage("t1"));
			await s.reopen();
			const listed = s.chatStore.listChats().filter((c) => c.id === older.id || c.id === newer.id);
			assert.deepEqual(listed.map((c) => c.id), [newer.id, older.id]);
			assert.equal(listed[1]!.kind, "teach");
			assert.equal(listed[0]!.kind, "practice");
			assert.equal(listed[1]!.messageCount, 0);
			for (const field of ["messages", "turns", "imageSnapshots", "extractions", "tree", "sideChats"]) assert.equal(field in listed[1]!, false, field);
			listed[1]!.title = "mutated";
			assert.equal(s.chatStore.listChats().find((c) => c.id === older.id)!.title, "Older");
		});

		it("deleteChat removes the record durably", async () => {
			const s = await open();
			const { id } = s.chatStore.createChat("Doomed");
			assert.equal(s.chatStore.deleteChat(id), true);
			assert.equal(s.chatStore.deleteChat(id), false);
			await s.reopen();
			assert.equal(s.chatStore.getChat(id), null);
			assert.equal(s.chatStore.listChats().some((c) => c.id === id), false);
		});
	});
}
