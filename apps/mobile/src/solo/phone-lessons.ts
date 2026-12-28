/**
 * The lessons of this phone (issue 12): the phone's store, its models and the
 * lesson engine. One for each app run, made at the first use.
 */
import { configureAssistants, configureChatGPT } from "lh-solo-engine";

import { chatGPTPhone } from "@/lib/chatgpt-native";
import { pagesLimited } from "@/lib/app-guards";
import { hiddenPages } from "@/lib/hidden-pages";
import { pageFetch } from "@/lib/page-fetch";
import { providerKeys } from "@/lib/provider-keys";
import { providerFetch } from "@/lib/provider-network";
import { resolveSettings } from "@/lib/shared";
import { openPhoneStore, type LocalStore } from "@/store/local-store";

import { deepgramGrant } from "./deepgram-token";
import { createLessonTurns } from "./lesson-turns";
import { createLocalFetch } from "./local-fetch";
import { createPhoneModels } from "./phone-models";
import { phoneSearch } from "./phone-search";

function createLessons(store: LocalStore) {
	const phone = chatGPTPhone();
	if (phone) configureChatGPT(() => phone.auth.accessToken());
	const models = createPhoneModels({
		phone,
		settings: () => store.settings.readSettings(),
		keys: providerKeys.all,
		fetchFor: providerFetch,
	});
	configureAssistants({ ...hiddenPages, readPage: pageFetch });
	const turns = createLessonTurns({
		store,
		openEngine: models.forSession,
		openCheapEngine: models.cheap,
		assistants: {
			openEngine: models.forSlot,
			// The test of a demo runs model code with no tap (D-031).
			refuse: (kind) =>
				kind === "demo" && !pagesLimited() ? "Demos need iOS 17 or later on this iPhone." : null,
			search: async () =>
				phoneSearch(
					resolveSettings(store.settings.readSettings()).agent.search?.engine,
					await providerKeys.all(),
					providerFetch,
				),
		},
	});
	const dictationToken = async () =>
		deepgramGrant((await providerKeys.all()).DEEPGRAM_API_KEY, providerFetch("deepgram"));
	return {
		store,
		models,
		assistants: turns.assistants,
		fetch: createLocalFetch(store, turns, dictationToken),
	};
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
