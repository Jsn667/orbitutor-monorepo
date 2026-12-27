/** The model of a lesson on this phone, and the texts of the engine's errors (issue 12). */
import { chatGPTStreamError, providerStreamError } from "lh-solo-engine";

import { ChatGPTError } from "@/lib/chatgpt-auth";
import type { ChatGPTPhone } from "@/lib/chatgpt-native";
import type { ChatRecord, UserSettings } from "@/lib/shared";
import { describeError } from "@/lib/user-error";
import { phoneLessonFetch } from "@/solo/phone-lessons";
import { createPhoneModels } from "@/solo/phone-models";

jest.mock("@/lib/chatgpt-native", () => ({ chatGPTPhone: () => null }));
jest.mock("@/store/expo-sql", () => {
	throw new Error("no native module");
});

const MODELS = [
	{ slug: "gpt-5.5", visibility: "hide" },
	{ slug: "not-in-the-catalog", visibility: "list" },
	{ slug: "gpt-5.2", visibility: "list" },
	{ slug: "gpt-5", visibility: "list" },
];
const record = (id?: string) =>
	({ settings: id ? { model: { provider: "chatgpt", id } } : undefined }) as ChatRecord;

const signedOut = () => Promise.reject(new ChatGPTError("expired"));
function choice(
	answer: () => unknown,
	token = async () => "token",
	models: NonNullable<UserSettings["models"]> = {},
	keys: Record<string, string> = {},
) {
	const fetch = jest.fn(async () => answer());
	const phone = { auth: { accessToken: token }, fetch } as unknown as ChatGPTPhone;
	const phoneModels = createPhoneModels({
		phone,
		settings: () => ({ version: 1, models }),
		keys: async () => keys,
		fetchFor: () => jest.fn(),
	});
	return {
		pick: phoneModels.forSession,
		cheap: phoneModels.cheap,
		forSlot: phoneModels.forSlot,
		fetch,
	};
}
const CLAUDE = { provider: "anthropic", id: "claude-opus-4-5" };
const GEMINI = { provider: "google", id: "gemini-2.5-pro" };
const KEYS = { ANTHROPIC_API_KEY: "sk-a", GEMINI_API_KEY: "g" };
const own = (model: typeof CLAUDE) => ({ settings: { model } }) as ChatRecord;
const ok = (models: unknown) => () => ({ ok: true, json: async () => ({ models }) });

it("takes the first model that the engine knows, and keeps the session's own model", async () => {
	const { pick, fetch } = choice(ok(MODELS));
	expect((await pick(record())).model.id).toBe("gpt-5.2");
	expect((await pick(record("gpt-5"))).model.id).toBe("gpt-5");
	expect((await pick(record("gpt-5.5"))).model.id).toBe("gpt-5.2"); // no longer offered
	expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
	["noModel", ok([MODELS[1]]), undefined],
	["network", () => Promise.reject(new TypeError("offline")), undefined],
	["signIn", () => ({ ok: false, status: 401 }), undefined],
	["notAllowed", () => ({ ok: false, status: 403 }), undefined],
	["limit", () => ({ ok: false, status: 429 }), undefined],
	["unavailable", () => ({ ok: false, status: 500 }), undefined],
	["signIn", ok(MODELS), signedOut],
	["network", ok(MODELS), () => Promise.reject(new ChatGPTError("network"))],
])("refuses with %s", async (code, answer, token) => {
	await expect(choice(answer, token).pick(record())).rejects.toMatchObject({ code });
});

it("a session uses its own model, then Strong, with no ChatGPT sign-in", async () => {
	const strong = { model: CLAUDE, thinkingLevel: "high" as const };
	const a = choice(ok(MODELS), signedOut, { strong }, KEYS);
	expect(await a.pick(record())).toMatchObject({ model: CLAUDE, level: "high" });
	expect((await a.pick(own(GEMINI))).model).toMatchObject(GEMINI);
	// A desktop session can have a model that this phone cannot use.
	const desktopOnly = own({ provider: "claude-code", id: "opus" });
	expect((await a.pick(desktopOnly)).model).toMatchObject(CLAUDE);
	expect((await a.pick(record("gpt-5"))).model).toMatchObject(CLAUDE);
});

it("says what is wrong with the saved model", async () => {
	const strong = { model: CLAUDE };
	await expect(choice(ok(MODELS), signedOut, { strong }).pick(record())).rejects.toMatchObject({
		code: "keyMissing",
	});
	const gone = { model: { provider: "anthropic", id: "claude-0" } };
	await expect(
		choice(ok(MODELS), signedOut, { strong: gone }, KEYS).pick(record()),
	).rejects.toMatchObject({ code: "modelGone" });
	await expect(choice(ok(MODELS), signedOut).pick(own(CLAUDE))).rejects.toMatchObject({
		code: "keyMissing",
	});
});

it("the graph updates use Cheap, or the lesson's model when Cheap cannot be used", async () => {
	const cheap = { model: GEMINI };
	expect(await choice(ok(MODELS)).cheap()).toBeNull();
	expect((await choice(ok(MODELS), signedOut, { cheap }, KEYS).cheap())?.model).toMatchObject(
		GEMINI,
	);
	const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
	expect(await choice(ok(MODELS), signedOut, { cheap }).cheap()).toBeNull();
	warn.mockRestore();
});

it("has its own message for each error text of a provider, with no part of the key", () => {
	const raw = [
		"429 Too many requests",
		"402 Insufficient balance",
		"401 Incorrect API key provided: sk-abcd",
		"403 Forbidden",
		"404 model: claude-0",
		"529 overloaded_error",
		"terminated",
	];
	const shown = raw.map((text) => {
		const log = jest.fn();
		const message = describeError({ message: providerStreamError(text) }, log);
		expect(log).not.toHaveBeenCalled();
		return message;
	});
	expect(new Set(shown).size).toBe(6);
	expect(shown.join()).not.toContain("sk-");
});

it.each([
	["The provider refused the API key.", "OpenAI API error (401): 401 Unauthorized"],
	["The provider refused the API key.", 'Error: 401 {"error":{"message":"no"}}'],
	[
		"The provider refused the API key.",
		'403 {"error":{"type":"permission_error","message":"Your API key does not have permission."}}',
	],
	[
		"The provider refused the API key.",
		'{"error":{"code":400,"message":"API key not valid. Pass a valid API key."}}',
	],
	[
		"The provider refused the request.",
		'403 {"error":{"type":"permission_error","message":"Your region is not supported."}}',
	],
	["The provider refused the request.", "Error: OpenAI API error (403): 403 Blocked topic"],
	["The provider refused the request.", "403 Blocked topic: credit unions, balance of power"],
	[
		"The provider's usage limit is reached.",
		'400 {"error":{"message":"Your credit balance is too low to access the API."}}',
	],
	["The provider does not offer this model.", "404 status code (no body)"],
	["The provider is not available.", 'got status: UNAVAILABLE. {"error":{"code":503}}'],
	["The provider is not available.", '{"type":"error","error":{"type":"overloaded_error"}}'],
	["The reply stopped before it was complete.", "404 Not Found"],
	["The reply stopped before it was complete.", "You have no permission to read this file"],
	["The reply stopped before it was complete.", "The stream ended after 512 tokens"],
])("saves %p for the provider's text %p", (saved, raw) => {
	expect(providerStreamError(raw)).toBe(saved);
});

it("has its own message for each error text of the engine", () => {
	const raw = ["429", "scope", "401", "403", "aborted", "model", "incomplete", "other"];
	for (const text of raw) {
		const log = jest.fn();
		const shown = describeError({ message: chatGPTStreamError(text) }, log);
		expect(log).not.toHaveBeenCalled();
		expect(shown).not.toMatch(/API-key|Providers/);
	}
});

it("refuses each request when the phone's store does not open", async () => {
	const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
	const res = await phoneLessonFetch("/api/chats");
	expect(warn).toHaveBeenCalledTimes(1);
	warn.mockRestore();
	const log = jest.fn();
	expect(describeError({ status: res.status, body: await res.json() }, log)).toMatch(
		/saved lessons/,
	);
	expect(log).not.toHaveBeenCalled();
});

it("an assistant uses the model of its slot, and no other model in its place", async () => {
	const models = { strong: { model: CLAUDE }, vision: { model: GEMINI } };
	const a = choice(ok(MODELS), undefined, models, KEYS);
	expect((await a.forSlot("vision")).model).toMatchObject(GEMINI);
	await expect(a.forSlot("cheap")).rejects.toMatchObject({ code: "noModel" });
	const noKey = choice(ok(MODELS), undefined, models);
	await expect(noKey.forSlot("vision")).rejects.toMatchObject({ code: "keyMissing" });
});
