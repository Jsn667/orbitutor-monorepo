/**
 * The settings of lessons on this phone in the real screens (issue 12 E): the
 * setup, Providers, Agent, Graph and the menus of New session.
 */
import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import path from "node:path";

import { ChatGPTError, type Account } from "@/lib/chatgpt-auth";
import { makeTestStore } from "../helpers/local-store";
import { inTab } from "../helpers/tabs";
import { ONBOARDING_FINISHED, ONBOARDING_KEY } from "../helpers/onboarding";

const mockKeychain = new Map<string, string>();
const mockPhone = {
	store: null as ReturnType<typeof makeTestStore> | null,
	account: null as Account | null,
	signIn: jest.fn(),
	signOut: jest.fn(),
	/** The Keychain refuses to save a key. */
	keysFail: false,
	offline: false,
};
jest.mock("expo-secure-store", () => ({
	AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
	WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
	getItemAsync: async (key: string) => {
		// The real Keychain can give the pairing before the choice.
		if (key === "lh.flags.v1") await new Promise((done) => setTimeout(done, 20));
		return mockKeychain.get(key) ?? null;
	},
	setItemAsync: async (key: string, value: string) => {
		if (mockPhone.keysFail && key === "lh.keys.v1") throw new Error("keychain refused");
		mockKeychain.set(key, value);
	},
	deleteItemAsync: async (key: string) => void mockKeychain.delete(key),
}));
jest.mock("expo-device", () => ({ deviceName: "Test iPhone" }));
jest.mock("expo-camera", () => ({
	CameraView: () => null,
	useCameraPermissions: () => [{ granted: false }, async () => ({ granted: false })],
}));
jest.mock("@/lib/native-pinned-fetch", () => ({
	nativePinnedFetch: () => () => Promise.reject(new Error("no Mac")),
}));
jest.mock("@/store/local-store", () => ({
	...jest.requireActual("@/store/local-store"),
	openPhoneStore: () => mockPhone.store,
}));
jest.mock("@/lib/chatgpt-native", () => {
	const phone = {
		auth: {
			account: async () => mockPhone.account,
			accessToken: async () => "token",
			signIn: () => mockPhone.signIn(),
			signOut: () => mockPhone.signOut(),
			cancel: () => {},
		},
		fetch: async () => {
			if (mockPhone.offline) throw new TypeError("offline");
			return {
				ok: true,
				json: async () => ({
					models: ["gpt-5.5", "gpt-5"].map((slug) => ({ slug, visibility: "list" })),
				}),
			};
		},
	};
	return { chatGPTPhone: () => phone };
});

const APP = path.resolve(__dirname, "../../src/app");
jest.setTimeout(20_000);
const ACCOUNT = { clientId: "c", subject: "s", email: "me@example.com", tokens: {} } as Account;
const KEY = "AIza-0123456789";
const settings = () => mockPhone.store!.settings.readSettings();
const open = (initialUrl: string) => renderRouter(APP, { initialUrl });

mockPhone.store = makeTestStore();
beforeEach(() => {
	mockKeychain.clear();
	// The wizard is over: these tests start after it (slice L8).
	mockKeychain.set(ONBOARDING_KEY, ONBOARDING_FINISHED);
	mockKeychain.set(
		"lh.flags.v1",
		JSON.stringify({ v: 1, overrides: { onPhone: true }, chosen: "onPhone" }),
	);
	mockPhone.store!.settings.writeSettings({ version: 1 });
	Object.assign(mockPhone, { account: null, keysFail: false, offline: false });
	mockPhone.signIn.mockReset().mockImplementation(async () => {
		mockPhone.account = ACCOUNT;
	});
	mockPhone.signOut.mockReset().mockImplementation(async () => {
		mockPhone.account = null;
		return true;
	});
	jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

async function addKey(name: string, key: string) {
	await fireEvent.changeText(await screen.findByTestId(`key-${name}-field`), key);
	await fireEvent.press(screen.getByTestId(`key-${name}-save`));
}

it("a new learner connects ChatGPT and saves the three models", async () => {
	mockKeychain.set("lh.flags.v1", JSON.stringify({ v: 1, overrides: { onPhone: true } }));
	await open("/");
	await fireEvent.press(await screen.findByTestId("choose-phone"));
	expect(await screen.findByText("You need one connection to start.")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("chatgpt"));
	expect(screen.getByText(/are sent to ChatGPT/)).toBeTruthy();
	await fireEvent.press(screen.getByTestId("chatgpt-sign-in"));
	await fireEvent.press(await screen.findByTestId("setup-save"));
	const model = { provider: "chatgpt", id: "gpt-5.5" };
	expect(settings()?.models).toMatchObject({
		strong: { model, thinkingLevel: "medium" },
		cheap: { model },
		vision: { model },
	});
	await waitFor(() => expect(screen.queryByTestId("setup-save")).toBeNull());
});

it("a learner with only a key chooses each model", async () => {
	await open("/setup-models");
	await fireEvent.press(await screen.findByTestId("key-GEMINI_API_KEY"));
	await addKey("GEMINI_API_KEY", KEY);
	expect(await screen.findByTestId("setup-save")).toBeDisabled();
	for (const slot of ["strong", "cheap", "vision"]) {
		await fireEvent.press(screen.getByTestId(`slot-${slot}`));
		await fireEvent.changeText(screen.getByTestId(`slot-${slot}-list-search`), "2.5 pro");
		await fireEvent.press(screen.getByTestId(`slot-${slot}-list-google/gemini-2.5-pro`));
	}
	await fireEvent.press(screen.getByTestId("setup-save"));
	expect(settings()?.models?.vision?.model).toEqual({ provider: "google", id: "gemini-2.5-pro" });
});

it("Providers: adds, masks and removes a key", async () => {
	await open("/providers");
	await fireEvent.press(await screen.findByTestId("add-provider"));
	await fireEvent.changeText(screen.getByTestId("providers-list-search"), "groq");
	await fireEvent.press(screen.getByTestId("providers-list-GROQ_API_KEY"));
	expect(screen.getByText(/are sent to Groq/)).toBeTruthy();
	await addKey("GROQ_API_KEY", "gsk_ 12");
	expect(screen.getByTestId("key-GROQ_API_KEY-error")).toHaveTextContent(/not a complete key/);
	mockPhone.keysFail = true;
	await addKey("GROQ_API_KEY", "gsk_0123456789");
	expect(await screen.findByText("The phone could not save the key. Try again.")).toBeTruthy();
	mockPhone.keysFail = false;
	await addKey("GROQ_API_KEY", "gsk_0123456789");
	expect(await screen.findByText("…6789 · 14 chars")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("key-GROQ_API_KEY"));
	await fireEvent.press(screen.getByTestId("key-GROQ_API_KEY-remove"));
	await waitFor(() => expect(screen.queryByTestId("key-GROQ_API_KEY")).toBeNull());
	expect(mockKeychain.get("lh.keys.v1")).toBe("{}");
});

it("Providers: the ChatGPT sign-in fails, works, and an unconfirmed sign-out says so", async () => {
	mockPhone.signIn.mockRejectedValueOnce(new ChatGPTError("declined"));
	await open("/providers");
	await fireEvent.press(await screen.findByTestId("chatgpt"));
	await fireEvent.press(screen.getByTestId("chatgpt-sign-in"));
	expect(await screen.findByTestId("chatgpt-error")).toHaveTextContent(/allow it/);
	await fireEvent.press(screen.getByTestId("chatgpt-sign-in"));
	expect(await screen.findByText("Manage…")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("chatgpt"));
	expect(screen.getByTestId("chatgpt-account")).toHaveTextContent("Signed in: me@example.com");
	mockPhone.signOut.mockResolvedValue(false);
	await fireEvent.press(screen.getByTestId("chatgpt-sign-out"));
	expect(await screen.findByTestId("chatgpt-error")).toHaveTextContent(/did not confirm/);
});

it("Agent and Graph save the desktop's record", async () => {
	mockPhone.account = ACCOUNT;
	await open("/agent");
	await waitFor(() => expect(screen.getByTestId("slot-strong")).toBeEnabled());
	await fireEvent.press(screen.getByTestId("slot-strong"));
	await fireEvent.press(screen.getByTestId("slot-strong-list-chatgpt/gpt-5"));
	await fireEvent.press(screen.getByTestId("slot-strong-thinking-high"));
	await fireEvent(screen.getByTestId("graph-tools"), "valueChange", false);
	await fireEvent.press(screen.getByTestId("quizzing-free"));
	const field = screen.getByTestId("compaction-threshold");
	for (const [text, saved] of [
		["200000", 200_000],
		["abc", 200_000],
		["", undefined],
	] as const) {
		await fireEvent.changeText(field, text);
		await fireEvent(field, "blur");
		expect(settings()?.compaction?.thresholdTokens).toBe(saved);
	}
	expect(settings()).toMatchObject({
		models: { strong: { model: { provider: "chatgpt", id: "gpt-5" }, thinkingLevel: "high" } },
		agent: { graphTools: { enabled: false }, tools: { explain: true } },
	});
	await screen.unmount();
	await open("/graph-settings");
	await fireEvent(await screen.findByTestId("graph-extraction"), "valueChange", false);
	await fireEvent(screen.getByTestId("graph-rendering"), "valueChange", false);
	expect(settings()?.graph).toMatchObject({ enabled: false, rendering: false });
});

it("says when a setting is not saved, and when the models cannot be read", async () => {
	mockPhone.account = ACCOUNT;
	mockPhone.offline = true;
	await open("/agent");
	expect(await screen.findByTestId("models-error")).toHaveTextContent(/could not reach ChatGPT/);
	jest.spyOn(mockPhone.store!.settings, "writeSettings").mockImplementation(() => {
		throw new Error("disk full");
	});
	await fireEvent.press(screen.getByTestId("quizzing-free"));
	expect(screen.getByTestId("settings-error")).toHaveTextContent(/could not save this setting/);
});

it("Settings opens the sections of the desktop", async () => {
	await open("/settings");
	await fireEvent.press(await screen.findByTestId("settings-agent"));
	expect(await screen.findByText("Compaction threshold")).toBeTruthy();
});

it("a new session keeps the model that the learner chose for it", async () => {
	mockPhone.account = ACCOUNT;
	await open("/new-session");
	await waitFor(() => expect(screen.getByTestId("new-session-model")).toBeEnabled());
	await fireEvent.press(screen.getByTestId("new-session-model"));
	await fireEvent.press(screen.getByTestId("new-session-model-list-chatgpt/gpt-5"));
	await fireEvent.press(screen.getByTestId("new-session-thinking-low"));
	await fireEvent.changeText(screen.getByTestId("opening-text"), "Tides");
	await fireEvent.press(screen.getByTestId("start-session"));
	await waitFor(() => expect(mockPhone.store!.chats.listChats()).toHaveLength(1));
	const [chat] = mockPhone.store!.chats.listChats();
	expect(mockPhone.store!.chats.getChat(chat!.id)?.settings).toEqual({
		model: { provider: "chatgpt", id: "gpt-5" },
		thinkingLevel: "low",
	});
});

it("a start with no model does not open the setup: only a move to this phone does", async () => {
	await open("/");
	await (await inTab("teach")).findByText("On this phone");
	await act(() => jest.advanceTimersByTimeAsync(500));
	expect(screen).toHavePathname("/");
});

it("Agent: the switches of the assistants, and no switch for pdf", async () => {
	await open("/agent");
	for (const tool of ["research", "demo", "visual"]) {
		expect(await screen.findByText(`Tool: ${tool}`)).toBeTruthy();
		expect(screen.getByTestId(`tool-${tool}`)).toHaveProp("value", true);
	}
	expect(screen.queryByText("Tool: pdf")).toBeNull();
	await fireEvent(screen.getByTestId("tool-demo"), "valueChange", false);
	expect(settings()?.agent).toEqual({ tools: { demo: false } });
	expect(screen.getByTestId("tool-demo")).toHaveProp("value", false);
});

it("Providers: the search keys, in the desktop's order", async () => {
	await open("/providers");
	await fireEvent.press(await screen.findByTestId("key-TAVILY_API_KEY"));
	expect(screen.getByText(/sends its search words to Tavily/)).toBeTruthy();
	await addKey("TAVILY_API_KEY", "tvly-0123456789");
	expect(await screen.findByText("…6789 · 15 chars")).toBeTruthy();
	const names = screen.getAllByText(/^(Tavily|Brave|Exa|Firecrawl|Ollama)$/);
	expect(names.map((n) => n.props.children)).toEqual([
		"Tavily",
		"Brave",
		"Exa",
		"Firecrawl",
		"Ollama",
	]);
});

const NO_SEARCH = "Add a search key in Providers to search the web";

it("Agent: Search engine with no key says what to do", async () => {
	await open("/agent");
	expect(await screen.findByText(NO_SEARCH)).toBeTruthy();
	expect(screen.getByText("Search engine")).toBeTruthy();
});

it("Agent: Search engine saves the choice, and says when its key is gone", async () => {
	mockKeychain.set("lh.keys.v1", JSON.stringify({ BRAVE_API_KEY: KEY }));
	await open("/agent");
	const brave = await screen.findByTestId("search-engine-brave");
	// An engine with no key cannot be chosen.
	expect(screen.getByTestId("search-engine-tavily")).toBeDisabled();
	await fireEvent.press(brave);
	expect(settings()?.agent).toEqual({ search: { engine: "brave" } });
	expect(screen.queryByText(NO_SEARCH)).toBeNull();
	await fireEvent.press(screen.getByTestId("search-engine-auto"));
	expect(settings()?.agent).toEqual({});
	expect(screen.queryByText(NO_SEARCH)).toBeNull();
	await screen.unmount();
	mockPhone.store!.settings.writeSettings({ version: 1, agent: { search: { engine: "tavily" } } });
	await open("/agent");
	expect(await screen.findByText(NO_SEARCH)).toBeTruthy();
});
