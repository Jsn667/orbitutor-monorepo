/**
 * GET /api/study/summary in the web app (slice L6): the streak, the calendar
 * and the counts come only from the signed-in user's own chats. User B never
 * sees user A's study days. With no user, the route fails closed. The
 * mounted route refuses a request with no session.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { StudySummary } from "@orbitutor/core/study-summary";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-study-"));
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
const { GET } = await import("@orbitutor/server/routes/study/summary.ts");
const { GET: mountedGET } = await import("../app/api/study/summary/route.ts");
const { setAuthForTesting } = await import("../server/auth.ts");

type Stores = typeof desktopStores;
const ctx = (userId: string) => ({ userId, sessionId: `session-${userId}`, epoch: 1 });
const loaded = new Set<string>();

/** A member whose listed methods work and whose others throw. */
function partial<T>(label: string, impl: Record<string, unknown>): T {
	return new Proxy(impl, {
		get: (target, method) =>
			method in target
				? target[method as string]
				: () => {
						throw new Error(`${label}.${String(method)} is not part of this test double`);
					},
	}) as T;
}

/** The stores of one user: the chat store with the given chats, and an
 *  in-memory review ledger (slice L1) with the given completed steps. */
function load(
	userId: string,
	chats: { id: string; kind?: "practice"; messages: LhMessage[] }[],
	completedSteps: string[] = [],
) {
	const stores = Object.fromEntries(
		Object.keys(desktopStores).map((member) => [member, partial(`${userId}:${member}`, {})]),
	) as unknown as Stores;
	stores.syncStore = noSyncStore;
	stores.chatStore = partial(`${userId}:chatStore`, {
		listChats: () => chats.map(({ id }) => ({ id, title: id })),
		getChat: (id: string) => {
			const chat = chats.find((c) => c.id === id);
			return chat ? { ...chat, title: id, createdAt: "2026-01-01T00:00:00.000Z" } : null;
		},
	});
	const at = new Date().toISOString();
	const ledger: unknown[] = [
		{ type: "backfill", version: 1, at },
		...completedSteps.map((stepId) => ({
			type: "completed",
			lessonChatId: chats[0]?.id ?? "none",
			stepId,
			at,
		})),
	];
	stores.practiceReviewStore = partial(`${userId}:practiceReviewStore`, {
		readEvents: () => [...ledger],
		appendEvents: (events: unknown[]) => ledger.push(...events),
	});
	const scratchDir = path.join(directory, "scratch", userId);
	fs.mkdirSync(scratchDir, { recursive: true });
	registerUserData(userId, {
		stores,
		scratchDir,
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

const user = (id: string, at: number) =>
	({ id, role: "user", content: "hi", timestamp: at }) as unknown as LhMessage;
const summaryAs = async (userId: string): Promise<StudySummary> => {
	const res = await runAsUser(ctx(userId), () =>
		GET(new Request("http://localhost/api/study/summary?tz=UTC")),
	);
	assert.equal(res.status, 200);
	return (await res.json()) as StudySummary;
};

describe("GET /api/study/summary (hosted)", () => {
	it("reads only the signed-in user's chats", async () => {
		const now = Date.now();
		load(
			"user-a",
			[
				{ id: "chat_a1", messages: [user("u1", now)] },
				{ id: "chat_a2", messages: [user("u2", now - 1000)] },
			],
			["s1", "s2", "s3"],
		);
		load("user-b", []);
		const a = await summaryAs("user-a");
		assert.equal(a.counts.total.lessonsStarted, 2);
		assert.equal(a.studiedToday, true);
		assert.equal(a.streak, 1);
		assert.equal(a.counts.total.stepsComplete, 3);
		const b = await summaryAs("user-b");
		assert.equal(b.counts.total.lessonsStarted, 0);
		assert.equal(b.studiedToday, false);
		assert.equal(b.streak, 0);
		assert.equal(b.studyDays, 0);
		assert.equal(b.counts.total.stepsComplete, 0);
	});

	it("fails closed with no user context", async () => {
		load("user-a", [{ id: "chat_a1", messages: [user("u1", Date.now())] }]);
		await assert.rejects(
			async () => GET(new Request("http://localhost/api/study/summary?tz=UTC")),
			/user/i,
		);
	});

	it("refuses the mounted route with no session", async () => {
		load("user-a", [{ id: "chat_a1", messages: [user("u1", Date.now())] }]);
		// An auth that finds no session for the request.
		setAuthForTesting({
			api: { getSession: async () => ({ response: null, headers: new Headers() }) },
		} as never);
		try {
			const res = await mountedGET(new Request("http://localhost/api/study/summary?tz=UTC"));
			assert.equal(res.status, 401);
			assert.doesNotMatch(await res.text(), /lessonsStarted/);
		} finally {
			setAuthForTesting(undefined);
		}
	});
});
