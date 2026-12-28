/**
 * Pages on a machine that cannot serve the user: proxy.ts runs the ownership
 * step and answers 503 + Retry-After (a navigation gets a minimal page that
 * refreshes itself, no client JS) instead of the error page: a replayed
 * request whose owner is busy, a full machine, a draining machine. An owner
 * passes through with the owner headers. Real sessions, leases, Postgres.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { AUTH_PROVIDER_ENV_VARS } from "@orbitutor/core/auth-keys";

const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-page-unavailable-")));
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

await import("./helpers/hosted-hooks.ts"); // first: the web app's hooks (server/hooks.ts)
const { startTestDb } = await import("./helpers/hosted-pg.ts");
const { startHostedSessions } = await import("./helpers/hosted-session.ts");
const { USER_A, USER_B } = await import("./helpers/e2e-stack.ts");

const { NextRequest } = await import("next/server");
const { proxy } = await import("../proxy.ts");
const ownership = await import("../server/ownership.ts");
const userData = await import("../server/user-data.ts");
const { claimLease } = await import("../server/lease.ts");
const { registerSseClient, resetShutdownStateForTests } = await import("../server/shutdown.ts");

const shutdownState = (globalThis as unknown as { __lhHostedShutdown: { draining: boolean } }).__lhHostedShutdown;

describe("hosted pages when this machine cannot serve the user", () => {
	let db: Awaited<ReturnType<typeof startTestDb>>;
	let sessions: Awaited<ReturnType<typeof startHostedSessions>>;
	let aliceId = "";

	before(async () => {
		db = await startTestDb();
		process.env.DATABASE_URL = db.appUrl;
		sessions = await startHostedSessions(db);
		(await import("../server/boot.ts")).bootHosted();
		ownership.configureOwnershipForTests({ db: () => db.appPool });
	});

	after(async () => {
		delete process.env.ORBITUTOR_MAX_LOADED_USERS;
		resetShutdownStateForTests();
		userData.configureUserDataLoader(undefined);
		ownership.configureUnloadHooks(undefined);
		await sessions?.stop();
		await db?.stop();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	type Kind = "navigate" | "rsc";
	function page(user: { browser: { header(): string } }, kind: Kind = "navigate", headers: Record<string, string> = {}) {
		const base: Record<string, string> = kind === "navigate"
			? { accept: "text/html,application/xhtml+xml", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }
			: { accept: "*/*", rsc: "1", "sec-fetch-mode": "cors" };
		return new NextRequest(`${sessions.base}/chat/new`, { headers: { ...base, cookie: user.browser.header(), ...headers } });
	}

	async function assertRestartingPage(response: Response) {
		assert.equal(response.status, 503);
		assert.equal(response.headers.get("retry-after"), "2");
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
		const html = await response.text();
		assert.match(html, /<meta http-equiv="refresh" content="2">/);
		assert.match(html, /OrbiTutor is busy\. Retrying…/);
		assert.doesNotMatch(html, /<script/i, "no client JS");
	}

	it("the owner passes through with the owner headers, and the user is loaded", async () => {
		const alice = await sessions.signIn(USER_A);
		const response = await proxy(page(alice));
		assert.equal(response.headers.get("x-middleware-next"), "1");
		assert.ok(response.headers.get("x-orbitutor-instance"));
		assert.match(response.headers.get("server-timing") ?? "", /user-load;dur=/);
		assert.ok(userData.getLoadedUserData(alice.userId));
		aliceId = alice.userId;
	});

	it("the page policy permits the user's own profile picture and no other remote image", async () => {
		const erin = await sessions.signIn({ ...USER_A, sub: "erin-sub", email: "erin@example.test", name: "Erin" });
		const images = async () => /img-src ([^;]*)/.exec((await proxy(page(erin))).headers.get("content-security-policy") ?? "")?.[1];
		assert.equal(await images(), "'self' data: blob:");
		await db.appPool.query('UPDATE "user" SET image = $1 WHERE id = $2', ["https://pictures.example/a/erin.png?size=96", erin.userId]);
		assert.equal(await images(), "'self' data: blob: https://pictures.example/a/erin.png");
	});

	it("draining: a navigation gets the self-refreshing 503 page, an RSC fetch the JSON 503", async () => {
		const bob = await sessions.signIn(USER_B);
		shutdownState.draining = true;
		try {
			await assertRestartingPage(await proxy(page(bob)));
			const rsc = await proxy(page(bob, "rsc"));
			assert.equal(rsc.status, 503);
			assert.equal(rsc.headers.get("retry-after"), "2");
			assert.equal(((await rsc.json()) as { error: string }).error, "OrbiTutor is busy. Retrying…");
		} finally {
			shutdownState.draining = false;
		}
	});

	it("after a replay, while another machine holds the lease: 503 page; before a replay: the fly-replay passes through", async () => {
		const carol = await sessions.signIn({ ...USER_A, sub: "carol-sub", email: "carol@example.test", name: "Carol" });
		await claimLease(db.appPool, carol.userId, { machineId: "machine-other", bootId: "boot-other" });
		await assertRestartingPage(await proxy(page(carol, "navigate", { "fly-replay-src": "instance=machine-other" })));
		const replay = await proxy(page(carol));
		assert.equal(replay.status, 503);
		assert.equal(replay.headers.get("fly-replay"), "instance=machine-other;timeout=5s;fallback=force_self");
		assert.equal(await replay.text(), "");
	});

	it("a full machine (loaded-user cap, nobody evictable): 503 page", async () => {
		process.env.ORBITUTOR_MAX_LOADED_USERS = "1";
		// Alice holds an open stream, so she cannot be evicted to make room.
		const unregister = registerSseClient(aliceId, () => {});
		try {
			const dave = await sessions.signIn({ ...USER_A, sub: "dave-sub", email: "dave@example.test", name: "Dave" });
			await assertRestartingPage(await proxy(page(dave)));
			assert.throws(() => userData.getLoadedUserData(dave.userId), /not loaded/);
			assert.ok(userData.getLoadedUserData(aliceId), "alice stays loaded");
		} finally {
			unregister();
			delete process.env.ORBITUTOR_MAX_LOADED_USERS;
		}
	});
});
