/** A long name must not stop a lesson (ADR 0005, section 9). */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { cutName, LESSON_NAME_CHARS } from "@orbitutor/core/lesson-name";
import { practiceTitle } from "@orbitutor/core/practice-source";
import { mergeFamily, nameHash, newFamily } from "@orbitutor/core/sync/lesson";
import { parseFamily, parseGraph } from "@orbitutor/core/sync/parse";
import { wireGraph } from "@orbitutor/core/sync/graph-lines";
import { wireVersion } from "@orbitutor/core/sync/version";
import { iso, NOW, sent, user, version } from "./helpers/sync-records.ts";

const L = "chat_mv27rrra_feff23b6";
const LONG = "x".repeat(LESSON_NAME_CHARS + 1);

describe("a long lesson name", () => {
	it("is cut at 200, and never in a character pair", () => {
		assert.equal(cutName(LONG), LONG.slice(1));
		assert.equal(cutName(LONG.slice(1)), LONG.slice(1));
		assert.equal(cutName(`${"x".repeat(199)}😀`), "x".repeat(199));
		assert.equal(cutName(`${"x".repeat(198)}😀`), `${"x".repeat(198)}😀`);
	});
	it("travels, and the two devices agree after one sync", () => {
		const own = newFamily(L, [version([user("a")], { name: { value: LONG, change: 5, by: "phone" } })]);
		const body = sent({ versions: [wireVersion(own.versions[0]!, "phone")], deletes: [] });
		assert.equal(body.versions[0]!.name.value.length, LESSON_NAME_CHARS);
		const { family } = mergeFamily(L, null, parseFamily(body, L, "phone"), { from: "phone", carrier: "p", now: NOW }, () => []);
		assert.equal(nameHash(family), nameHash(own));
		// An older app does not cut it.
		assert.equal(parseFamily(sent({ versions: own.versions, deletes: [] }), L, "phone").versions[0]!.name.value.length, LESSON_NAME_CHARS);
	});
	it("a practice of a long lesson gets a good name", () => {
		assert.equal(practiceTitle(LONG, ["a", "b"]).endsWith(" (2 steps)"), true);
		for (const title of [practiceTitle(LONG, ["a", "b"]), practiceTitle("x", [LONG])]) assert.ok(title.length <= LESSON_NAME_CHARS && title.startsWith("Practice: x"));
	});
	it("the rename route of the computer cuts it", async () => {
		process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "sync-names-"));
		const { stores } = await import("../src/server/index.ts");
		const { PUT } = await import("../src/routes/chats/[id].ts");
		const { id } = stores.chatStore.createChat("Lesson");
		const answer = await PUT(new Request("http://localhost", { method: "PUT", body: JSON.stringify({ title: `  ${LONG}` }) }), { params: Promise.resolve({ id }) });
		assert.deepEqual(await answer.json(), { title: LONG.slice(1) });
		assert.equal(stores.chatStore.getChat(id)!.title, LONG.slice(1));
	});
});

it("a file name with 255 characters travels, without its folder", () => {
	const filePath = "n".repeat(252) + ".md";
	const wire = wireGraph({ nodes: [], chains: [], coverage: [], checkpoints: [] }, [{ id: "src_000000000001", filePath: `/Users/x/${filePath}`, importedAt: iso(1) } as never]);
	const { graph, skipped } = parseGraph(sent(wire), "phone");
	assert.deepEqual([graph.notes[0]!.filePath, skipped], [filePath, []]);
});
