/**
 * Makes `tests/fixtures/store-v1.db.gz`: a database with schema version 1, as
 * the app before ADR 0005 slice S3 made it. The migration tests open it.
 *
 * The file came from the store code of commit 575520aa. Code with a later
 * schema cannot make it again, so do not call this function from a test.
 * `RAW` is a mark for provider text that must not stay on the disk. All
 * lessons are test data: the golden data of `packages/server`, and small ones.
 */
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

import type { ChatRecord, JobRecord, LhMessage } from "@/lib/shared";
import { sha256OfBase64 } from "@/store/image-files";

import { makeTestStore } from "./local-store";
import { PNG, RAW, V1_LESSON } from "./store-v1";

const GOLDEN = path.resolve(__dirname, "../../../../packages/server/tests/fixtures/golden-data");
const read = (name: string) => fs.readFileSync(path.join(GOLDEN, name), "utf8");
const lines = (name: string) =>
	read(`graph/${name}.jsonl`)
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as never);

/** The form of a real refusal, so that the rules see it as provider text. */
const raw = (where: string) => `401 Incorrect API key provided: ${RAW} ${where}`;
const T = "2026-11-20T10:00:00.000Z";
const user = (id: string, content = `text ${id}`) =>
	({ id, role: "user", content, timestamp: 1 }) as LhMessage;
const reply = (id: string, extra: object = {}) =>
	({
		id,
		role: "assistant",
		content: [{ type: "text", text: `text ${id}` }],
		stopReason: "stop",
		timestamp: 2,
		...extra,
	}) as unknown as LhMessage;
const failed = (id: string, text: string) =>
	reply(id, { content: [], stopReason: "error", errorMessage: text, diagnostics: [{ raw: text }] });
const steer = (id: string, text: string) =>
	({
		id,
		role: "custom",
		customType: "subagent-steer",
		content: `The result: Research failed: ${text}`,
		display: true,
		details: {
			jobId: "job_a",
			result: { kind: "research", brief: `Research failed: ${text}`, sources: [] },
		},
		timestamp: 3,
	}) as unknown as LhMessage;

export function makeStoreV1(out: string): void {
	const file = `${out}.tmp`;
	const store = makeTestStore(file);
	for (const name of fs.readdirSync(path.join(GOLDEN, "chats")))
		store.chats.importChat(JSON.parse(read(`chats/${name}`)) as ChatRecord, "local");
	for (const name of fs.readdirSync(path.join(GOLDEN, "jobs")))
		store.jobs.importJob(JSON.parse(read(`jobs/${name}`)) as JobRecord);
	for (const line of lines("nodes")) store.graph.appendNode(line);
	for (const line of lines("chains")) store.graph.appendChain(line);
	for (const line of lines("sessions")) store.graph.appendCheckpoint(line);
	for (const line of lines("coverage")) store.graph.appendCoverage(line);
	for (const source of Object.values(JSON.parse(read("graph/sources.json")) as object))
		store.graph.upsertSource(source as never);
	store.graph.writePositions(
		(JSON.parse(read("graph/positions.json")) as { positions: never }).positions,
	);
	store.settings.writeSettings(JSON.parse(read("settings.json")) as never);

	// A lesson of the learner with provider text in each place that can have it.
	const lesson = store.chats.createChat("Phone lesson");
	if (lesson.id !== V1_LESSON) throw new Error(`The id is ${lesson.id}`);
	// This text goes away in version 1, but its old pages stay in the file.
	store.chats.saveMessages(lesson.id, [user("m1"), failed("old", raw("old page"))]);
	const shot = sha256OfBase64(PNG);
	store.chats.saveImageSnapshot(lesson.id, shot, {
		mimeType: "image/png",
		data: PNG,
		width: 2,
		height: 3,
	});
	store.chats.saveMessages(lesson.id, [
		user("m1"),
		reply("m2"),
		steer("m3", `the search crashed — ${raw("steer")}`),
		failed("m4", raw("reply")),
	]);
	store.chats.saveSettings(lesson.id, { model: { provider: "openai", id: "gpt-test" } });
	store.chats.appendTurnUsage(lesson.id, {
		id: "t1",
		messageId: "m2",
		at: T,
		model: "openai:gpt-test",
		steps: [],
	});
	store.chats.updateSideChats(lesson.id, () => [
		{
			id: "s1",
			anchor: { messageId: "m2", partId: "m2-t0", blockIndex: 0, blockText: "b" },
			open: true,
			createdAt: T,
			messages: [
				{ id: "q1", role: "user", text: "why", at: T },
				{ id: "a1", role: "assistant", text: "", at: T, error: raw("side chat") },
			],
		} as never,
	]);
	const job = store.jobs.createJob({ kind: "research", chatId: lesson.id, toolCallId: "call_1" });
	store.jobs.updateJob(job.id, { status: "error", error: raw("job") });

	// A practice session with its source, and a field that no build knows.
	store.chats.importChat(
		{
			id: "chat_practice_00000001",
			title: "Practice",
			kind: "practice",
			createdAt: T,
			updatedAt: T,
			messages: [user("p1")],
			practiceSource: { lessonChatId: lesson.id, stepIds: ["a"] },
			futureField: { a: 1 },
		} as unknown as ChatRecord,
		"local",
	);
	// Copies of a computer: one with a record, and one with only its list row.
	const copy = { title: "Copy", createdAt: T, updatedAt: T };
	store.chats.importChat(
		{ ...copy, id: "chat_mirror_00000001", messages: [user("c1")] } as ChatRecord,
		"mirror",
	);
	store.chats.importSummary(
		{
			...copy,
			id: "chat_mirror_00000002",
			kind: "teach",
			messageCount: 4,
			phase: "teach",
		} as never,
		"mirror",
	);
	const gone = store.chats.createChat("Deleted");
	store.chats.deleteChat(gone.id);

	// Rows that this build cannot read. The migration must keep them as they are.
	store.db.run("INSERT INTO graph_nodes (id, json) VALUES ('', 'not json')");
	store.db.run(
		"INSERT INTO jobs (id, chat_id, tool_call_id, updated_at, json) VALUES ('job_bad', ?, 'x', ?, 'not json')",
		lesson.id,
		T,
	);
	store.db.run(
		"INSERT INTO messages (chat_id, seq, id, role, json) VALUES ('chat_practice_00000001', 1, 'bad', 'custom', 'not json')",
	);
	store.db.run(
		`INSERT INTO chats (id, title, created_at, updated_at, version, origin)
		 VALUES ('chat_newer_00000001', 'Newer', ?, ?, 99, 'local')`,
		T,
		T,
	);
	store.close();
	fs.writeFileSync(out, gzipSync(fs.readFileSync(file)));
	fs.rmSync(file);
}
