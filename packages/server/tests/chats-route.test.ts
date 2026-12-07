import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { configureChatsDir } from "#server/data-root.ts";
import { GET, POST } from "#server/routes/chats.ts";

test("the chats handlers run unbundled with package-local imports and honour the data-root seam", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "server-pkg-"));
	try {
		configureChatsDir(() => dir);
		const created = (await (await POST(new Request("http://x/api/chats", { method: "POST", body: JSON.stringify({ title: "Vectors" }) }))).json()) as { id: string };
		const listed = (await (await GET()).json()) as { chats: { id: string; title: string }[] };
		assert.deepEqual(listed.chats.map((c) => [c.id, c.title]), [[created.id, "Vectors"]]);
		assert.ok(fs.existsSync(path.join(dir, `${created.id}.json`)));
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
