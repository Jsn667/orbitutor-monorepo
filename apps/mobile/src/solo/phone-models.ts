/**
 * The models that this phone can use (issue 12 E): those of the ChatGPT plan,
 * and those of each provider that has an API key on this phone.
 */
import {
	chatGPTEngine,
	chatGPTModel,
	keyEngine,
	providerModels,
	thinkingLevels,
	type EngineModel,
	type PiEngine,
} from "lh-solo-engine";

import { API, ChatGPTError } from "@/lib/chatgpt-auth";
import type { ChatGPTPhone } from "@/lib/chatgpt-native";
import {
	AUTH_PROVIDER_KEYS,
	resolveConversationSpec,
	resolveSettings,
	type ChatRecord,
	type ModelSlotName,
	type UserSettings,
} from "@/lib/shared";

import { SoloRefusal, type SoloCode } from "./solo-refusal";

const BY_STATUS: Record<number, SoloCode> = { 401: "signIn", 403: "notAllowed", 429: "limit" };
/** With one of these, another saved model can still answer. */
const TRY_NEXT: SoloCode[] = ["signIn", "keyMissing", "modelGone"];

export interface PhoneModelsDeps {
	/** Null when this build cannot sign in to ChatGPT. */
	phone: ChatGPTPhone | null;
	settings(): UserSettings | null;
	/** The saved API keys, by the desktop's names (for example GEMINI_API_KEY). */
	keys(): Promise<Record<string, string>>;
	fetchFor(provider: string): typeof fetch;
}

/** A model in the menus of Settings and of New session. */
export interface ModelOption {
	provider: string;
	id: string;
	name: string;
	/** It can read pictures. */
	vision: boolean;
	levels: string[];
}
const option = (m: EngineModel): ModelOption => ({
	provider: m.provider,
	id: m.id,
	name: m.name,
	vision: m.input.includes("image"),
	levels: thinkingLevels(m),
});

type Spec = { provider: string; id: string; thinkingLevel?: string };

export function createPhoneModels(deps: PhoneModelsDeps) {
	let offered: EngineModel[] | null = null;

	async function readOffered(phone: ChatGPTPhone, token: string): Promise<EngineModel[]> {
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

	/** The models of the ChatGPT plan. Throws a SoloRefusal. */
	async function chatGPT(refresh = false): Promise<EngineModel[]> {
		if (!deps.phone) throw new SoloRefusal("signIn");
		let token: string;
		try {
			token = await deps.phone.auth.accessToken();
		} catch (error) {
			const code = error instanceof ChatGPTError ? error.code : null;
			throw new SoloRefusal(code === "network" || code === "unavailable" ? code : "signIn", error);
		}
		if (refresh || !offered) offered = await readOffered(deps.phone, token);
		return offered;
	}

	async function open({ provider, id, thinkingLevel }: Spec): Promise<PiEngine> {
		if (provider === "chatgpt") {
			const model = (await chatGPT()).find((m) => m.id === id);
			if (!model) throw new SoloRefusal("modelGone");
			return chatGPTEngine(model, deps.phone!.fetch, thinkingLevel);
		}
		const model = providerModels(provider).find((m) => m.id === id);
		const info = AUTH_PROVIDER_KEYS.find((p) => p.id === provider);
		if (!model || !info) throw new SoloRefusal("modelGone");
		const key = (await deps.keys())[info.envVar];
		if (!key) throw new SoloRefusal("keyMissing");
		return keyEngine(model, key, deps.fetchFor(provider), thinkingLevel);
	}

	const signedIn = async () => Boolean((await deps.phone?.auth.account())?.tokens);

	return {
		/** True when the phone has a sign-in or an API key for a model. */
		async connected(): Promise<boolean> {
			const keys = await deps.keys();
			return AUTH_PROVIDER_KEYS.some((p) => keys[p.envVar]) || signedIn();
		},
		/** The models that the learner can choose. `error`: the plan's models cannot be read now. */
		async list(): Promise<{ models: ModelOption[]; error?: unknown }> {
			const keys = await deps.keys();
			const own = AUTH_PROVIDER_KEYS.filter((p) => keys[p.envVar]).flatMap((p) =>
				providerModels(p.id),
			);
			try {
				const plan = (await signedIn()) ? await chatGPT(true) : [];
				return { models: [...plan, ...own].map(option) };
			} catch (error) {
				return { models: own.map(option), error };
			}
		},
		/** The session's own model, then Strong. With no Strong model: the first one of the plan. */
		async forSession(record: ChatRecord): Promise<PiEngine> {
			const { strong } = resolveSettings(deps.settings()).models;
			const own = record.settings?.model ? resolveConversationSpec(record.settings, strong) : null;
			let refused: unknown;
			if (own)
				try {
					return await open(own);
				} catch (error) {
					if (!(error instanceof SoloRefusal && TRY_NEXT.includes(error.code))) throw error;
					refused = error;
				}
			const next = resolveConversationSpec(
				{ thinkingLevel: record.settings?.thinkingLevel },
				strong,
			);
			if (next) return open(next);
			try {
				const [first] = await chatGPT();
				return chatGPTEngine(first!, deps.phone!.fetch, record.settings?.thinkingLevel);
			} catch (error) {
				throw refused ?? error;
			}
		},
		/** The model of a slot, for an assistant. There is no other model in its place. */
		async forSlot(slot: ModelSlotName): Promise<PiEngine> {
			const spec = resolveSettings(deps.settings()).models[slot];
			if (!spec) throw new SoloRefusal("noModel");
			return open(spec);
		},
		/** The Cheap model, or null when it is not set or cannot be used now. */
		async cheap(): Promise<PiEngine | null> {
			const { cheap } = resolveSettings(deps.settings()).models;
			if (!cheap) return null;
			return open(cheap).catch((error: unknown) => {
				console.warn("lesson: the Cheap model cannot be used", error);
				return null;
			});
		},
	};
}
