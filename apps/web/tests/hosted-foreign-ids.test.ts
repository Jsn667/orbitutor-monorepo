/**
 * Hosted: an id the signed-in user does not own — in the path, the body or
 * the query — answers 404 before any validation that could answer
 * differently (400/409), so another user's id looks exactly like one that
 * never existed. Real sessions (Better Auth + mock OIDC), real Postgres and
 * the hosted boot. The desktop keeps its own responses byte-identical.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { AUTH_PROVIDER_ENV_VARS } from "@orbitutor/core/auth-keys";

const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-foreign-ids-")));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
process.env.ORBITUTOR_SCRATCH_DIR = path.join(directory, "scratch");
process.env.ORBITUTOR_BLOB_DIR = path.join(directory, "blobs");
process.env.ORBITUTOR_KEK_V1 = Buffer.from("test-kek-v1-0123456789abcdef0123").toString("base64");
process.env.ORBITUTOR_KEK_ACTIVE = "1";
delete process.env.R2_ENDPOINT;
for (const name of [...AUTH_PROVIDER_ENV_VARS, "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) delete process.env[name];
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
const { startTestDb } = await import("./helpers/hosted-pg.ts");
const { startHostedSessions } = await import("./helpers/hosted-session.ts");
const { USER_A, USER_B } = await import("../e2e/stack/mock-oidc.ts");

type Params<T> = { params: Promise<T> };
const p = <T>(value: T): Params<T> => ({ params: Promise.resolve(value) });

async function loadRoutes() {
	return {
		chats: await import("../app/api/chats/route.ts"),
		chat: await import("../app/api/chats/[id]/route.ts"),
		sideChats: await import("../app/api/chats/[id]/side-chats/route.ts"),
		sideThread: await import("../app/api/chats/[id]/side-chats/[threadId]/route.ts"),
		sideStop: await import("../app/api/chats/[id]/side-chats/[threadId]/stop/route.ts"),
		extract: await import("../app/api/graph/coverage/extract/route.ts"),
		sources: await import("../app/api/graph/sources/route.ts"),
		folder: await import("../app/api/graph/sources/folders/[id]/route.ts"),
		ownership: await import("../src/server/hosted/ownership.ts"),
		userData: await import("../src/server/hosted/user-data.ts"),
		boot: await import("../src/server/hosted/boot.ts"),
	};
}

describe("hosted: foreign ids answer 404", () => {
	let db: Awaited<ReturnType<typeof startTestDb>>;
	let sessions: Awaited<ReturnType<typeof startHostedSessions>>;
	let routes: Awaited<ReturnType<typeof loadRoutes>>;
	let alice: Awaited<ReturnType<typeof sessions.signIn>>;
	let bobChat: string;
	let bobFolder: string;

	before(async () => {
		db = await startTestDb();
		process.env.DATABASE_URL = db.appUrl;
		sessions = await startHostedSessions(db);
		routes = await loadRoutes();
		routes.boot.bootHosted();
		routes.ownership.configureOwnershipForTests({ db: () => db.appPool });
		alice = await sessions.signIn(USER_A);
		const bob = await sessions.signIn(USER_B);
		const created = await routes.chats.POST(bob.request("/api/chats", { json: { title: "Bob's chat" } }));
		bobChat = ((await created.json()) as { id: string }).id;
		const folder = await routes.sources.POST(bob.request("/api/graph/sources", { json: { action: "create-folder", name: "Bob's folder", parentId: null } }));
		assert.equal(folder.status, 200, await folder.clone().text());
		bobFolder = ((await folder.json()) as { createdFolderId: string }).createdFolderId;
		assert.ok(bobChat && bobFolder);
	});

	after(async () => {
		routes?.userData.configureUserDataLoader(undefined);
		routes?.ownership.configureUnloadHooks(undefined);
		await sessions?.stop();
		await db?.stop();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	async function assertNotFound(response: Response, expected: Record<string, unknown>) {
		assert.equal(response.status, 404, await response.clone().text());
		assert.deepEqual(await response.json(), expected);
	}

	it("POST /api/graph/coverage/extract with another user's chatId (and an unknown one) is 404, not 202", async () => {
		for (const chatId of [bobChat, "chat_never_existed"]) {
			await assertNotFound(await routes.extract.POST(alice.request("/api/graph/coverage/extract", { json: { chatId } })), { error: "Unknown chat" });
		}
	});

	it("DELETE /api/chats/[id] is 404 with or without a mode, and Bob's chat survives", async () => {
		for (const query of ["", "?mode=preserve-graph", "?mode=delete-nodes"]) {
			await assertNotFound(await routes.chat.DELETE(alice.request(`/api/chats/${bobChat}${query}`, { method: "DELETE" }), p({ id: bobChat })), { error: "No such session", code: "not_found" });
		}
	});

	it("side chats: POST with an invalid body, PATCH and stop are 404 for another user's chat", async () => {
		await assertNotFound(await routes.sideChats.POST(alice.request(`/api/chats/${bobChat}/side-chats`, { json: {} }), p({ id: bobChat })), { error: "Unknown chat" });
		await assertNotFound(await routes.sideChats.POST(alice.request(`/api/chats/${bobChat}/side-chats`, { json: { anchor: { messageId: "m", block: 0 }, text: "hi" } }), p({ id: bobChat })), { error: "Unknown chat" });
		await assertNotFound(await routes.sideThread.PATCH(alice.request(`/api/chats/${bobChat}/side-chats/t1`, { method: "PATCH", json: null }), p({ id: bobChat, threadId: "t1" })), { error: "Unknown chat" });
		await assertNotFound(await routes.sideStop.POST(alice.request(`/api/chats/${bobChat}/side-chats/t1/stop`, { method: "POST" }), p({ id: bobChat, threadId: "t1" })), { error: "Unknown chat" });
	});

	it("DELETE /api/graph/sources/folders/[id] is 404 with a bad mode or scope, and Bob's folder survives", async () => {
		const scope = { parentId: null, folderIds: [bobFolder], chatIds: [], noteIds: [] };
		for (const [query, body] of [["", undefined], ["?mode=preserve-graph", {}], ["?mode=preserve-graph", scope]] as const) {
			const request = alice.request(`/api/graph/sources/folders/${bobFolder}${query}`, { method: "DELETE", ...(body === undefined ? {} : { json: body }) });
			await assertNotFound(await routes.folder.DELETE(request, p({ id: bobFolder })), { error: "This folder no longer exists.", code: "not_found" });
		}
	});

	it("Bob still has his chat and folder", async () => {
		const bob = await sessions.signIn(USER_B);
		assert.equal((await routes.chat.GET(bob.request(`/api/chats/${bobChat}`), p({ id: bobChat }))).status, 200);
		const directory = (await (await (routes.sources.GET as unknown as (r: Request) => Promise<Response>)(bob.request("/api/graph/sources"))).json()) as { organization: { folders: { id: string }[] } };
		assert.ok(directory.organization.folders.some((f) => f.id === bobFolder));
	});

	it("the owner keeps the route's own validation (400 for a missing mode, 409 for nothing running)", async () => {
		const created = await routes.chats.POST(alice.request("/api/chats", { json: { title: "Alice's chat" } }));
		const id = ((await created.json()) as { id: string }).id;
		const bad = await routes.chat.DELETE(alice.request(`/api/chats/${id}`, { method: "DELETE" }), p({ id }));
		assert.equal(bad.status, 400);
		assert.equal(((await bad.json()) as { code: string }).code, "bad_mode");
		const stop = await routes.sideStop.POST(alice.request(`/api/chats/${id}/side-chats/t1/stop`, { method: "POST" }), p({ id, threadId: "t1" }));
		assert.equal(stop.status, 409);
	});

	it("desktop (ORBITUTOR_HOSTED unset) keeps its responses for unknown ids", async () => {
		const saved = process.env.ORBITUTOR_HOSTED;
		delete process.env.ORBITUTOR_HOSTED;
		try {
			const req = (url: string, init: RequestInit = {}) => new Request(`http://127.0.0.1:3000${url}`, init);
			const bad = await routes.chat.DELETE(req("/api/chats/nope", { method: "DELETE" }), p({ id: "nope" }));
			assert.equal(bad.status, 400);
			assert.deepEqual(await bad.json(), { error: 'mode is required and must be "preserve-graph" or "delete-nodes"', code: "bad_mode" });
			const stop = await routes.sideStop.POST(req("/api/chats/nope/side-chats/t1/stop", { method: "POST" }), p({ id: "nope", threadId: "t1" }));
			assert.equal(stop.status, 409);
			assert.deepEqual(await stop.json(), { error: "No side answer is running" });
			const side = await routes.sideChats.POST(req("/api/chats/nope/side-chats", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }), p({ id: "nope" }));
			assert.equal(side.status, 400);
			const folder = await routes.folder.DELETE(req("/api/graph/sources/folders/nope", { method: "DELETE" }), p({ id: "nope" }));
			assert.equal(folder.status, 400);
		} finally {
			process.env.ORBITUTOR_HOSTED = saved;
		}
	});
});
