/**
 * GET /api/practice/due in the web app (slice L3): the due steps come only
 * from the signed-in user's own ledger and lessons. With no user, the route
 * fails closed. The mounted route refuses a request with no session.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-due-"));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

await import("./helpers/hosted-hooks.ts"); // first: the web app's hooks (server/hooks.ts)
const { runAsUser } = await import("../server/user-context.ts");
const { registerUserData, unregisterUserData } = await import("../server/user-data.ts");
const { desktopStores, noSyncStore } = await import("../server/active-stores.ts");
const { GET } = await import("@orbitutor/server/routes/practice/due.ts");
const { GET: mountedGET } = await import("../app/api/practice/due/route.ts");
const { setAuthForTesting } = await import("../server/auth.ts");

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const ctx = (userId: string) => ({ userId, sessionId: `session-${userId}`, epoch: 1 });
const loaded = new Set<string>();

/** A member whose listed methods work and whose others throw. */
const partial = (label: string, impl: Record<string, unknown>) =>
	new Proxy(impl, {
		get: (target, method) =>
			target[method as string] ??
			(() => {
				throw new Error(`${label}.${String(method)} is not part of this test double`);
			}),
	});

/** One user with `lessons`, and a ledger where step "a" of each id in
 *  `completed` was complete 3 days ago (thus it is due). */
function load(userId: string, lessons: string[], completed: string[], badPlan?: string) {
	const stores = Object.fromEntries(
		Object.keys(desktopStores).map((member) => [member, partial(`${userId}:${member}`, {})]),
	);
	stores.syncStore = noSyncStore;
	stores.chatStore = partial(`${userId}:chatStore`, {
		getLesson: (id: string) =>
			lessons.includes(id)
				? {
						id,
						title: `${userId} ${id}`,
						tree: {
							nodes: id === badPlan ? 5 : [{ id: "a", title: "Step A" }],
							edges: [],
							version: 1,
						},
						messages: [],
					}
				: null,
	});
	stores.practiceReviewStore = partial(`${userId}:practiceReviewStore`, {
		readEvents: () => [
			{ type: "backfill", version: 1, at: ago(3) },
			...completed.map((id) => ({
				type: "completed",
				lessonChatId: id,
				stepId: "a",
				at: ago(3),
			})),
		],
	});
	registerUserData(userId, {
		stores,
		scratchDir: directory,
		flush: async () => {},
		dispose: async () => {},
	} as never);
	loaded.add(userId);
}

afterEach(() => {
	for (const userId of loaded) unregisterUserData(userId);
	loaded.clear();
});
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const dueAs = async (userId: string) => {
	const res = await runAsUser(ctx(userId), () => GET());
	assert.equal(res.status, 200);
	const body = (await res.json()) as { steps: { lessonChatId: string; lessonTitle: string }[] };
	return body.steps.map((s) => `${s.lessonChatId}: ${s.lessonTitle}`);
};

describe("GET /api/practice/due (hosted)", () => {
	it("gives each user only the due steps of the user's own ledger and lessons", async () => {
		load("user-a", ["chat_a"], ["chat_a"]);
		// B's ledger names A's lesson too: B's stores do not have it.
		load("user-b", ["chat_b"], ["chat_a", "chat_b"]);
		load("user-c", [], []);
		assert.deepEqual(await dueAs("user-a"), ["chat_a: user-a chat_a"]);
		assert.deepEqual(await dueAs("user-b"), ["chat_b: user-b chat_b"]);
		assert.deepEqual(await dueAs("user-c"), []);
	});

	it("skips only the lesson with a bad plan (error state: bad plan)", async (t) => {
		load("user-a", ["chat_a", "chat_bad"], ["chat_bad", "chat_a"], "chat_bad");
		t.mock.method(console, "error", () => {});
		assert.deepEqual(await dueAs("user-a"), ["chat_a: user-a chat_a"]);
	});

	it("gives no steps with no user context", async (t) => {
		load("user-a", ["chat_a"], ["chat_a"]);
		t.mock.method(console, "error", () => {});
		const res = await GET();
		assert.equal(res.status, 500);
		assert.deepEqual(await res.json(), { error: "The practice data could not be read." });
	});

	it("refuses the mounted route with no session", async () => {
		load("user-a", ["chat_a"], ["chat_a"]);
		setAuthForTesting({
			api: { getSession: async () => ({ response: null, headers: new Headers() }) },
		} as never);
		try {
			// Next gives each route the request; the type of this route does not show it.
			const get = mountedGET as (request: Request) => Promise<Response>;
			const res = await get(new Request("http://localhost/api/practice/due"));
			assert.equal(res.status, 401);
			assert.doesNotMatch(await res.text(), /chat_a/);
		} finally {
			setAuthForTesting(undefined);
		}
	});
});
