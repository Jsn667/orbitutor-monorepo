/** The store of the phone does not open: each cause has its own code and a clear message. */
import { describeError } from "@/lib/user-error";
import { NewerSchemaError } from "@/store/schema";

import { makeTestStore } from "../helpers/local-store";
import type { TestStore } from "../helpers/sync-records";

const mockOpen: { store: TestStore | null; error: unknown } = { store: null, error: null };
jest.mock("@/store/local-store", () => ({
	...jest.requireActual("@/store/local-store"),
	openPhoneStore: (log: (reason: unknown) => void) => {
		if (!mockOpen.store) log(mockOpen.error);
		return mockOpen.store;
	},
}));
// The first load of the lesson engine with an empty cache needs some seconds.
jest.setTimeout(30_000);

jest.mock("@/lib/chatgpt-native", () => ({ chatGPTPhone: () => null }));

beforeEach(() => jest.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

it("tells the cause, then opens the lessons, counts the day and calculates the hashes", async () => {
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const { phoneLessonFetch } =
		require("@/solo/phone-lessons") as typeof import("@/solo/phone-lessons");
	const code = async (error: unknown) => {
		mockOpen.error = error;
		const answer = await phoneLessonFetch("/api/chats");
		expect(answer.status).toBe(503);
		const { error: text } = (await answer.json()) as { error: string };
		expect(JSON.parse(await answer.text())).toEqual({ error: text });
		return text;
	};
	const full = await code(new Error("database or disk is full"));
	expect(full).toBe("solo:full");
	expect(describeError(new Error(full))).toBe(
		"This phone has no space for the lessons. Free some space, and then try again.",
	);
	const newer = await code(new NewerSchemaError(9));
	expect(newer).toBe("solo:newer");
	expect(describeError(new Error(newer))).toBe(
		"A newer version of OrbiTutor saved these lessons. Update OrbiTutor on this phone.",
	);
	expect(await code(new Error("no such module: secret path"))).toBe("solo:store");

	const store = makeTestStore();
	mockOpen.store = store;
	store.db.run(
		"INSERT INTO graph_sources (id, json) VALUES ('src_1', ?)",
		JSON.stringify({ id: "src_1", filePath: "a", importedAt: "x" }),
	);
	const { id } = store.chats.createChat("Gone");
	store.chats.deleteChat(id);
	expect((await phoneLessonFetch("/api/chats")).status).toBe(200);
	expect(store.sync.families.trash()[0]!.daysLeft).toBe(29);
	await phoneLessonFetch("/api/chats");
	expect(store.sync.families.trash()[0]!.daysLeft).toBe(29);
	for (
		let i = 0;
		i < 100 && !store.db.first("SELECT hash FROM graph_sources WHERE hash IS NOT NULL");
		i++
	)
		await new Promise((r) => setTimeout(r, 5));
	expect(store.db.first("SELECT hash FROM graph_sources")).toEqual({ hash: expect.any(String) });
	store.close();
});
