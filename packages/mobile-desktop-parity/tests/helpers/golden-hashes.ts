/// <reference types="node" />
/** The sync hashes of the golden data. The desktop and the phone run this with their own `sync`. */
import fs from "node:fs";
import path from "node:path";

type Sync = typeof import("@orbitutor/core/sync/index");

export function goldenHashes(sync: Sync, server: string): Record<string, string> {
	const dir = path.join(server, "tests/fixtures/golden-data");
	const lines = (file: string) =>
		fs
			.readFileSync(path.join(dir, "graph", `${file}.jsonl`), "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
	const graph = {
		nodes: lines("nodes"),
		chains: lines("chains"),
		coverage: lines("coverage"),
		checkpoints: lines("sessions"),
	};
	const hashes: Record<string, string> = { graph: sync.graphHash(sync.wireGraph(graph, [])) };
	for (const file of fs.readdirSync(path.join(dir, "chats"))) {
		const lesson = JSON.parse(fs.readFileSync(path.join(dir, "chats", file), "utf8"));
		const none = { change: 0, by: "computer" as const };
		const version = sync.versionOfRecord(
			lesson,
			{ ...none, value: lesson.title },
			{ ...none, value: null },
			{},
		);
		const copy = { ...version, messages: version.messages.slice(0, -2) };
		copy.messages.push({ ...lesson.messages[0], id: "other" });
		const family = sync.newFamily(lesson.id, [version, copy]);
		hashes[`${file} family`] = sync.familyHash(family);
		hashes[`${file} names`] = sync.nameHash(family);
		hashes[`${file} messages`] = sync.messagesHash(version.messages);
		hashes[`${file} records`] = sync
			.recordsOf(family)
			.map((record) => record.recordId)
			.join(" ");
	}
	return hashes;
}
