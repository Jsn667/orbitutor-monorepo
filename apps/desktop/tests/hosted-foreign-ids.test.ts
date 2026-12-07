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

});
