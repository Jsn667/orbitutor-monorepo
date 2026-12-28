/**
 * A lesson on this phone in the real screens (issue 12, slice A): no Mac, no
 * pairing, scripted replies, and the desktop's lesson engine.
 */
import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import path from "node:path";

import { makeTestStore } from "../helpers/local-store";
import { resetWebviews, sendFromPage, webviews } from "../helpers/fake-webview";
import { call, QUESTION, say, scriptedEngine, type Scripted } from "../helpers/scripted-engine";

const mockKeychain = new Map<string, string>([
	[
		"lh.flags.v1",
		JSON.stringify({ v: 1, overrides: { macRemote: false, onPhone: true }, developer: true }),
	],
]);
jest.mock("expo-secure-store", () => ({
	AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
	WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
	getItemAsync: async (key: string) => mockKeychain.get(key) ?? null,
	setItemAsync: async (key: string, value: string) => void mockKeychain.set(key, value),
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
jest.mock("@/lib/reveal-gate", () => {
	const actual = jest.requireActual("@/lib/reveal-gate");
	return { ...actual, createRevealGate: () => actual.createRevealGate(0) };
});
const mockPhone = {
	signedIn: true,
	engine: null as ReturnType<typeof scriptedEngine>["engine"] | null,
	/** The engine of the assistants (the model gpt-5.4). */
	helper: null as ReturnType<typeof scriptedEngine>["engine"] | null,
	store: null as ReturnType<typeof makeTestStore> | null,
};
jest.mock("@/store/local-store", () => ({
	...jest.requireActual("@/store/local-store"),
	openPhoneStore: () => mockPhone.store,
}));
jest.mock("@/lib/chatgpt-native", () => ({
	chatGPTPhone: () => ({
		auth: {
			account: async () => null,
			accessToken: async () => {
				if (!mockPhone.signedIn) throw new Error("no account");
				return "token";
			},
		},
		fetch: async () => ({
			ok: true,
			json: async () => ({
				models: ["gpt-5.5", "gpt-5.4"].map((slug) => ({ slug, visibility: "list" })),
			}),
		}),
	}),
}));
jest.mock("lh-solo-engine", () => ({
	...jest.requireActual("lh-solo-engine"),
	chatGPTEngine: ({ id }: { id: string }) =>
		id === "gpt-5.4" ? mockPhone.helper : mockPhone.engine,
}));

const APP = path.resolve(__dirname, "../../src/app");
jest.setTimeout(20_000);

function replies(list: Scripted[]) {
	mockPhone.engine = scriptedEngine(list).engine;
}
mockPhone.store = makeTestStore();

async function start(text: string) {
	await renderRouter(APP, { initialUrl: "/" });
	expect((await screen.findAllByText("On this phone"))[0]).toBeTruthy();
	await waitFor(() => expect(screen.getAllByTestId("new-session")[0]).toBeEnabled());
	await fireEvent.press(screen.getAllByTestId("new-session")[0]!);
	await fireEvent.changeText(await screen.findByTestId("opening-text"), text);
	await fireEvent.press(screen.getByTestId("start-session"));
}

it("teaches with no Mac: the question, the answer and the next reply", async () => {
	replies([
		[say("Welcome. First a short question."), call("probe", QUESTION)],
		[say("Good. The Moon it is.")],
	]);
	await start("Teach me how the tides work.");
	expect(await screen.findByText("Welcome. First a short question.")).toBeTruthy();
	await fireEvent.press(await screen.findByTestId("option-a"));
	await fireEvent.press(screen.getByTestId("submit-answer"));
	expect(await screen.findByText("Good. The Moon it is.")).toBeTruthy();
	expect(mockPhone.store!.chats.listChats()).toHaveLength(1);
});

it("an assistant with no model: the lesson goes on, and the card opens the setup", async () => {
	replies([
		[call("probe_done", { assessment: { strands: [{ strand: "Tides", assessment: "New." }] } })],
		[say("I have a plan.")],
		[call("visual", { brief: "The Earth and the Moon." })],
		[say("In words, then.")],
		[say("Go on.")],
	]);
	await start("Show me the tides.");
	expect(await screen.findByText("Figure agent needs model setup")).toBeTruthy();
	expect(await screen.findByText("In words, then.")).toBeTruthy();
	await fireEvent.press(screen.getByText("Set up models"));
	await waitFor(() => expect(screen).toHavePathname("/setup-models"));
});

/** Sets the models of the assistants, and starts a lesson that uses one tool. */
async function startWith(tool: ReturnType<typeof call>, helper: Scripted[]) {
	const model = { provider: "chatgpt", id: "gpt-5.4" };
	mockPhone.store!.settings.writeSettings({
		models: { vision: { model }, cheap: { model } },
	} as never);
	mockPhone.helper = scriptedEngine(helper).engine;
	replies([
		[call("probe_done", { assessment: { strands: [{ strand: "Tides", assessment: "New." }] } })],
		[say("I have a plan.")],
		[tool],
		[say("Wait a moment.")],
		[say("Look at the Moon.")],
	]);
	resetWebviews();
	await start("Show me the tides.");
}

it("draws a figure with the real lessons of the phone and the hidden page", async () => {
	await startWith(call("visual", { brief: "The Earth and the Moon." }), [
		[call("write_svg", { svg: "<svg><title>one</title></svg>" })],
		[call("render_svg", {})],
		[call("write_svg", { svg: "<svg><title>two</title></svg>" })],
		[call("render_svg", {})],
		[say("Two circles.")],
	]);
	const hidden = () =>
		webviews().find((w) => String(w.props.injectedJavaScript).includes("figure-png"));
	// The page stops (each island loads one more time): the assistant tries again.
	await waitFor(() => expect(hidden()).toBeDefined());
	const first = hidden()!;
	expect((first.props.source as { html: string }).html).toContain("one");
	await act(async () => (first.props.onError as () => void)());
	await waitFor(() => expect(hidden()).not.toBe(undefined));
	await waitFor(() => expect((hidden()!.props.source as { html: string }).html).toContain("two"));
	await act(async () => sendFromPage(hidden()!, { type: "figure-png", data: "iVBORw0KGgo=" }));
	expect(await screen.findByText("Figure agent finished")).toBeTruthy();
	expect(await screen.findByText("Look at the Moon.")).toBeTruthy();
	expect(hidden()).toBeUndefined();
});

it("does not build a demo when the phone cannot limit the network of its test", async () => {
	await startWith(call("demo", { title: "Tides", brief: "Show the tides." }), [
		[call("write_demo", { html: "<p>x</p>" })],
	]);
	expect(await screen.findByText("Demo agent failed")).toBeTruthy();
	expect(mockPhone.store!.jobs.listJobs(mockPhone.store!.chats.listChats()[0]!.id)[0]!.error).toBe(
		"Demos need iOS 17 or later on this iPhone.",
	);
});

it("without a ChatGPT sign-in, the text goes back to the composer", async () => {
	mockPhone.signedIn = false;
	await start("Teach me the seasons.");
	expect(
		await screen.findByText("Open Settings, connect a provider, and then try again."),
	).toBeTruthy();
	await waitFor(() => expect(screen.getByTestId("composer")).toBeTruthy());
	expect(screen.getByDisplayValue("Teach me the seasons.")).toBeTruthy();
});

it("Settings works with no pairing", async () => {
	await renderRouter(APP, { initialUrl: "/settings" });
	const row = await screen.findByTestId("where-lessons-run");
	expect(row).toHaveTextContent("On this phone");
	await fireEvent.press(row);
	expect(await screen.findByLabelText("On this phone, in use")).toBeTruthy();
	expect(screen.queryByTestId("forget")).toBeNull();
});
