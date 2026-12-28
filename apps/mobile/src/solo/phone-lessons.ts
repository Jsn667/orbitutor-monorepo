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
import { hashOldLines } from "@/store/graph-sync";
import { openPhoneStore, type LocalStore } from "@/store/local-store";
import { NewerSchemaError } from "@/store/schema";
import { isDiskFull } from "@/store/sql";
import { localDay } from "@/store/sync-store";

import { deepgramGrant } from "./deepgram-token";
import { createLessonTurns } from "./lesson-turns";
import { createLocalFetch } from "./local-fetch";
import { createPhoneModels } from "./phone-models";
import { phoneSearch } from "./phone-search";
import { SoloRefusal, type SoloCode } from "./solo-refusal";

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
/** Why the store did not open the last time. */
let refusal: SoloCode = "store";
let lastDay = "";

const codeOf = (reason: unknown): SoloCode =>
	reason instanceof NewerSchemaError ? "newer" : isDiskFull(reason) ? "full" : "store";

/** The Trash counts the days on which the learner uses the app (ADR 0005, section 4). */
function countDay(store: LocalStore): void {
	const today = localDay(new Date());
	if (today === lastDay) return;
	lastDay = today;
	try {
		store.sync.passTrashDay(today);
	} catch (error) {
		// The lessons work without it. The next start of the app counts the day.
		console.warn("lessons: the day of the Trash is not counted", error);
	}
}

/** The phone's store, models and lessons. Null when the store does not open. */
export function phoneLessons() {
	if (!lessons) {
		const store = openPhoneStore((reason) => {
			refusal = codeOf(reason);
			console.warn("lessons: no store", reason);
		});
		lessons = store && createLessons(store);
		if (store)
			// The first sync needs the hashes. When this stops, the next start continues.
			void hashOldLines(store.sync.graph).catch((error: unknown) =>
				console.warn("lessons: some hashes are missing", error),
			);
	}
	if (lessons) countDay(lessons.store);
	return lessons;
}

/** Why `phoneLessons` gives null. `describeError` has the message. */
export const storeRefusal = (): SoloRefusal => new SoloRefusal(refusal);

function refused(): Response {
	const body = { error: storeRefusal().message };
	return {
		ok: false,
		status: 503,
		json: async () => body,
		text: async () => JSON.stringify(body),
	} as Response;
}

/** The fetch of this phone's lessons. Each request is refused when the store does not open. */
export const phoneLessonFetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
	phoneLessons()?.fetch(input, init) ?? refused()) as typeof globalThis.fetch;
