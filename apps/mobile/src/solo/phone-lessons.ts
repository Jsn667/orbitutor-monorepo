/**
 * The lessons of this phone (issue 12): the phone's store, its models and the
 * lesson engine. One for each app run, made at the first use.
 */
import { configureChatGPT } from "lh-solo-engine";

import { chatGPTPhone } from "@/lib/chatgpt-native";
import { providerKeys } from "@/lib/provider-keys";
import { providerFetch } from "@/lib/provider-network";
import { openPhoneStore, type LocalStore } from "@/store/local-store";

import { deepgramGrant } from "./deepgram-token";
import { createLessonTurns } from "./lesson-turns";
import { createLocalFetch } from "./local-fetch";
import { createPhoneModels } from "./phone-models";

function createLessons(store: LocalStore) {
	const phone = chatGPTPhone();
	if (phone) configureChatGPT(() => phone.auth.accessToken());
	const models = createPhoneModels({
		phone,
		settings: () => store.settings.readSettings(),
		keys: providerKeys.all,
		fetchFor: providerFetch,
	});
	const turns = createLessonTurns({
		store,
		openEngine: models.forSession,
		openCheapEngine: models.cheap,
	});
	const dictationToken = async () =>
		deepgramGrant((await providerKeys.all()).DEEPGRAM_API_KEY, providerFetch("deepgram"));
	return { store, models, fetch: createLocalFetch(store, turns, dictationToken) };
}

let lessons: ReturnType<typeof createLessons> | null = null;

/** The phone's store, models and lessons. Null when the store does not open. */
export function phoneLessons() {
	if (!lessons) {
		const store = openPhoneStore((reason) => console.warn("lessons: no store", reason));
		lessons = store && createLessons(store);
	}
	return lessons;
}

/** The fetch of this phone's lessons. Each request is refused when the store does not open. */
export const phoneLessonFetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
	phoneLessons()?.fetch(input, init) ??
	({
		ok: false,
		status: 503,
		json: async () => ({ error: "solo:store" }),
		text: async () => '{"error":"solo:store"}',
	} as Response)) as typeof globalThis.fetch;
