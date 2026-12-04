/** The model of a lesson on this phone, and the texts of the engine's errors (issue 12). */
import { chatGPTStreamError } from "lh-solo-engine";

import { ChatGPTError } from "@/lib/chatgpt-auth";
import type { ChatGPTPhone } from "@/lib/chatgpt-native";
import type { ChatRecord } from "@/lib/shared";
import { describeError } from "@/lib/user-error";
import { createModelChoice, phoneLessonFetch } from "@/solo/phone-lessons";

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

function choice(answer: () => unknown, token = async () => "token") {
	const fetch = jest.fn(async () => answer());
	const phone = { auth: { accessToken: token }, fetch } as unknown as ChatGPTPhone;
	return { pick: createModelChoice(phone), fetch };
}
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
	["signIn", ok(MODELS), () => Promise.reject(new ChatGPTError("expired"))],
	["network", ok(MODELS), () => Promise.reject(new ChatGPTError("network"))],
])("refuses with %s", async (code, answer, token) => {
	await expect(choice(answer, token).pick(record())).rejects.toMatchObject({ code });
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
