/**
 * Slice L6: the study card with no connection to the computer. The card
 * sends no request and shows nothing (the Practice tab already says to
 * connect). When the connection comes back, the card reads the summary.
 */

import { renderRouter, waitFor } from "expo-router/testing-library";
import path from "node:path";

import { FakeMac, pairedConnection } from "./helpers/fake-mac";
import { inTab } from "./helpers/tabs";

const mockKeychain = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
	AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
	WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
	getItemAsync: async (key: string) => mockKeychain.get(key) ?? null,
	setItemAsync: async (key: string, value: string) => void mockKeychain.set(key, value),
	deleteItemAsync: async (key: string) => void mockKeychain.delete(key),
}));
jest.mock("expo-device", () => ({ deviceName: "Test iPhone" }));
jest.mock("@/lib/native-pinned-fetch", () => ({
	nativePinnedFetch: () => {
		const f = globalThis.fetch as typeof fetch;
		return (url: string, init: RequestInit) => f(url, init);
	},
}));
jest.mock("expo-camera", () => ({
	CameraView: () => null,
	useCameraPermissions: () => [{ granted: false }, async () => ({ granted: false })],
}));

const APP = path.resolve(__dirname, "../src/app");
jest.setTimeout(20_000);

let mac: FakeMac;
/** The paths of the requests that reached the computer. */
let paths: string[];
let offline: boolean;
beforeEach(() => {
	mockKeychain.clear();
	mockKeychain.set("lh.connection.v1", pairedConnection());
	mac = new FakeMac();
	paths = [];
	offline = true;
	globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		if (offline) throw new TypeError("Network request failed");
		paths.push(new URL(url).pathname);
		return mac.handle(url, init);
	}) as unknown as typeof fetch;
});

it("shows no study card and sends no study request while the computer cannot be reached", async () => {
	await renderRouter(APP, { initialUrl: "/practice" });
	const tab = await inTab("practice");
	expect(await tab.findByText("Connect to the computer to see your sessions.")).toBeTruthy();
	expect(tab.queryByTestId("study-card")).toBeNull();
	expect(tab.queryByTestId("study-error")).toBeNull();
	expect(tab.queryByText("Study days")).toBeNull();
	expect(mac.studyTimeZones).toEqual([]);
});

it("reads the summary when the computer can be reached", async () => {
	offline = false;
	mac.studySummary = { ...(mac.studySummary as Record<string, unknown>), streak: 2 };
	await renderRouter(APP, { initialUrl: "/practice" });
	const tab = await inTab("practice");
	expect(await tab.findByTestId("study-streak")).toHaveTextContent("2 study days");
	await waitFor(() => expect(paths).toContain("/api/study/summary"));
});
