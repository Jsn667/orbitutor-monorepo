/**
 * The lessons of this phone (issue 12): the phone's store, the ChatGPT sign-in
 * and the lesson engine. One for each app run, made at the first use.
 */
import { chatGPTEngine, chatGPTModel, configureChatGPT, type EngineModel } from "lh-solo-engine";

import { API, ChatGPTError } from "@/lib/chatgpt-auth";
import { chatGPTPhone, type ChatGPTPhone } from "@/lib/chatgpt-native";
import type { ChatRecord } from "@/lib/shared";
import { openPhoneStore } from "@/store/local-store";

import { createLessonTurns, SoloRefusal, type SoloCode } from "./lesson-turns";
import { createLocalFetch } from "./local-fetch";

const BY_STATUS: Record<number, SoloCode> = { 401: "signIn", 403: "notAllowed", 429: "limit" };

/** The model for a session: its own, or the first one of the plan that the engine knows. */
export function createModelChoice(phone: ChatGPTPhone) {
	let offered: EngineModel[] | null = null;

	async function readOffered(token: string): Promise<EngineModel[]> {
		let response: Response;
		try {
			response = await phone.fetch(`${API}/models`, {
				headers: { Authorization: `Bearer ${token}` },
			});
		} catch (error) {
			throw new SoloRefusal("network", error);
		}
		if (!response.ok) throw new SoloRefusal(BY_STATUS[response.status] ?? "unavailable");
		const body = (await response.json().catch(() => null)) as { models?: unknown } | null;
		const models = Array.isArray(body?.models) ? (body.models as Record<string, unknown>[]) : [];
		const known = models
			.filter((m) => m.visibility === "list")
			.flatMap((m) => chatGPTModel(String(m.slug)) ?? []);
		if (known.length === 0) throw new SoloRefusal("noModel");
		return known;
	}

	return async (record: ChatRecord) => {
		let token: string;
		try {
			token = await phone.auth.accessToken();
		} catch (error) {
			const code = error instanceof ChatGPTError ? error.code : null;
			throw new SoloRefusal(code === "network" || code === "unavailable" ? code : "signIn", error);
		}
		offered ??= await readOffered(token);
		const own = record.settings?.model?.id;
		return chatGPTEngine(offered.find((m) => m.id === own) ?? offered[0]!, phone.fetch);
	};
}

let lessons: typeof globalThis.fetch | null = null;

/** The fetch of this phone's lessons. Each request is refused when the store does not open. */
export const phoneLessonFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	if (!lessons) {
		const store = openPhoneStore((reason) => console.warn("lessons: no store", reason));
		const phone = chatGPTPhone();
		if (phone) configureChatGPT(() => phone.auth.accessToken());
		if (store) {
			const turns = createLessonTurns({
				store,
				openEngine: phone
					? createModelChoice(phone)
					: () => Promise.reject(new SoloRefusal("signIn")),
			});
			lessons = createLocalFetch(store, turns);
		} else {
			return {
				ok: false,
				status: 503,
				json: async () => ({ error: "solo:store" }),
				text: async () => '{"error":"solo:store"}',
			} as Response;
		}
	}
	return lessons(input, init);
}) as typeof globalThis.fetch;
