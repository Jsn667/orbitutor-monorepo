/** The tabs say why the store of this phone does not open, and no "Loading…" stays below the error. */
import { fireEvent, renderRouter, waitFor } from "expo-router/testing-library";
import path from "node:path";

import { NewerSchemaError } from "@/store/schema";

import { makeTestStore } from "../helpers/local-store";
import { inTab } from "../helpers/tabs";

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
jest.mock("@/lib/chatgpt-native", () => ({ chatGPTPhone: () => null }));
const mockPhone = {
	reason: null as unknown,
	store: null as ReturnType<typeof makeTestStore> | null,
};
jest.mock("@/store/local-store", () => ({
	...jest.requireActual("@/store/local-store"),
	openPhoneStore: (log: (reason: unknown) => void) => {
		if (!mockPhone.store) log(mockPhone.reason);
		return mockPhone.store;
	},
}));

const APP = path.resolve(__dirname, "../../src/app");
// The first load of the lesson engine with an empty cache needs some seconds.
jest.setTimeout(30_000);
beforeEach(() => void jest.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

const REASONS: [string, unknown, RegExp][] = [
	["a store of a newer app", new NewerSchemaError(9), /Update OrbiTutor on this phone/],
	["a full phone", new Error("database or disk is full"), /This phone has no space/],
];

it.each(REASONS)("Practice: %s", async (_name, reason, text) => {
	mockPhone.reason = reason;
	await renderRouter(APP, { initialUrl: "/practice" });
	const tab = await inTab("practice");
	expect(await tab.findByTestId("study-error")).toHaveTextContent(text);
	expect(await tab.findByTestId("sessions-error")).toHaveTextContent(text);
	expect(tab.queryByText("Loading…")).toBeNull();
	expect(tab.queryByText(/computer/)).toBeNull();
});

it.each(REASONS)("Graph: %s", async (_name, reason, text) => {
	mockPhone.reason = reason;
	await renderRouter(APP, { initialUrl: "/graph" });
	const tab = await inTab("graph");
	expect(await tab.findByTestId("graph-error")).toHaveTextContent(text);
	expect(tab.queryByText("Loading…")).toBeNull();
});

it.each(REASONS)("Teach: %s", async (_name, reason, text) => {
	mockPhone.reason = reason;
	await renderRouter(APP, { initialUrl: "/" });
	const tab = await inTab("teach");
	expect(await tab.findByTestId("sessions-error")).toHaveTextContent(text);
	expect(tab.queryByText("Loading…")).toBeNull();
});

// The last test: after it, the store of this app run is open.
it("Practice: Try again opens the store when the cause is gone", async () => {
	mockPhone.reason = REASONS[1]![1];
	await renderRouter(APP, { initialUrl: "/practice" });
	const tab = await inTab("practice");
	await tab.findByTestId("study-error");
	mockPhone.store = makeTestStore();
	await fireEvent.press(tab.getByTestId("study-retry"));
	await waitFor(() => expect(tab.queryByTestId("study-error")).toBeNull());
	expect(tab.getByTestId("study-streak")).toBeTruthy();
});
