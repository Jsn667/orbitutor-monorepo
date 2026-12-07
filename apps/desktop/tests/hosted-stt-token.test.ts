/**
 * GET /api/stt/token without a Deepgram key: hosted answers 409 in the
 * provider-key envelope with web wording; the desktop keeps its 503.
 * Real sessions, real Postgres, the hosted boot.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { AUTH_PROVIDER_ENV_VARS } from "@orbitutor/core/auth-keys";

const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-stt-token-")));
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
const { USER_A } = await import("../e2e/stack/mock-oidc.ts");

const { isProviderKeyRefusal } = await import("@orbitutor/core");

const ownership = await import("../src/server/hosted/ownership.ts");
const userData = await import("../src/server/hosted/user-data.ts");
const route = await import("../app/api/stt/token/route.ts");
const GET = route.GET as unknown as (request: Request) => Promise<Response>;

describe("GET /api/stt/token without a Deepgram key", () => {
	let db: Awaited<ReturnType<typeof startTestDb>>;
	let sessions: Awaited<ReturnType<typeof startHostedSessions>>;

	before(async () => {
		db = await startTestDb();
		process.env.DATABASE_URL = db.appUrl;
		sessions = await startHostedSessions(db);
		(await import("../src/server/hosted/boot.ts")).bootHosted();
		ownership.configureOwnershipForTests({ db: () => db.appPool });
	});

	after(async () => {
		userData.configureUserDataLoader(undefined);
		ownership.configureUnloadHooks(undefined);
		await sessions?.stop();
		await db?.stop();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	it("hosted: 409 provider_key_missing with web wording (no auth.json/.env.local)", async () => {
		const alice = await sessions.signIn(USER_A);
		const res = await GET(alice.request("/api/stt/token"));
		assert.equal(res.status, 409);
		const body = (await res.json()) as { error: string; message: string; code: string };
		assert.equal(body.code, "provider_key_missing");
		assert.equal(body.error, "No Deepgram key is set — add one in Settings → Keys");
		assert.equal(body.message, body.error);
		assert.ok(isProviderKeyRefusal(body.error));
		assert.doesNotMatch(JSON.stringify(body), /auth\.json|\.env\.local|DEEPGRAM_API_KEY/);
	});

	it("desktop: unchanged 503", async () => {
		const saved = process.env.ORBITUTOR_HOSTED;
		delete process.env.ORBITUTOR_HOSTED;
		try {
			const res = await GET(new Request("http://127.0.0.1:3000/api/stt/token"));
			assert.equal(res.status, 503);
			assert.deepEqual(await res.json(), { message: "No DEEPGRAM_API_KEY — add it to auth.json (desktop) or .env.local (dev)." });
		} finally {
			process.env.ORBITUTOR_HOSTED = saved;
		}
	});
});
