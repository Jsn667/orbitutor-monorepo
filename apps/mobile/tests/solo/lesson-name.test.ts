/** A long lesson name on the phone (ADR 0005, section 9): the sync takes at most 200 characters. */
import { createLessonTurns } from "@/solo/lesson-turns";
import { createLocalFetch } from "@/solo/local-fetch";

import { makeTestStore } from "../helpers/local-store";
import { scriptedEngine } from "../helpers/scripted-engine";

it("a new name is cut at 200 characters", async () => {
	const store = makeTestStore();
	jest.spyOn(console, "info").mockImplementation(() => {});
	const fetch = createLocalFetch(
		store,
		createLessonTurns({
			store,
			openEngine: async () => scriptedEngine([]).engine,
			updateFlushMs: 1,
		}),
	);
	const { id } = store.chats.createChat("Lesson");
	const answer = await fetch(`/api/chats/${id}`, {
		method: "PUT",
		body: JSON.stringify({ title: `  ${"x".repeat(201)}` }),
	});
	expect(await answer.json()).toEqual({ title: "x".repeat(200) });
	expect(store.chats.getChat(id)?.title).toBe("x".repeat(200));
	store.close();
	jest.restoreAllMocks();
});
