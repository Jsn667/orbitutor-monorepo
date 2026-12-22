/** The first screen and "Where lessons run" in the real app shell (issue 12 C). */
import { fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import path from "node:path";

import { inTab } from "./helpers/tabs";
import { ONBOARDING_FINISHED, ONBOARDING_KEY } from "./helpers/onboarding";

const mockKeychain = new Map<string, string>();
/** The Keychain refuses to save the choice. */
let mockSaveFails = false;
jest.mock("expo-secure-store", () => ({
	getItemAsync: async (key: string) => mockKeychain.get(key) ?? null,
	setItemAsync: async (key: string, value: string) => {
		if (mockSaveFails && key === "lh.flags.v1") throw new Error("keychain refused: -34018");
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
	nativePinnedFetch: () => async (url: string) =>
		new Response(
			JSON.stringify(
				url.endsWith("/pair")
					? {
							token: "t".repeat(43),
							deviceId: "dev_1",
							protocol: 2,
							server: { name: "Studio", version: "0.9.0" },
						}
					: { ok: true },
			),
			{ status: 200 },
		),
}));

const APP = path.resolve(__dirname, "../src/app");
jest.setTimeout(20_000);
const PAYLOAD = JSON.stringify({
	lh: 2,
	name: "Studio",
	urls: ["https://192.168.1.20:47821"],
	pin: `sha256/${"A".repeat(42)}Q=`,
	code: "c".repeat(24),
});
const saved = () => JSON.parse(mockKeychain.get("lh.flags.v1")!);

/** A build that offers lessons on this phone. */
function setUp(chosen?: string) {
	mockKeychain.clear();
	// The wizard is over: these tests start after it (slice L8).
	mockKeychain.set(ONBOARDING_KEY, ONBOARDING_FINISHED);
	mockSaveFails = false;
	mockKeychain.set("lh.flags.v1", JSON.stringify({ v: 1, overrides: { onPhone: true }, chosen }));
}
async function pair() {
	await fireEvent.changeText(await screen.findByTestId("pairing-text"), PAYLOAD);
	await fireEvent.press(screen.getByTestId("pair"));
}

beforeEach(() => {
	setUp();
	jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it("a new learner can start without a computer, and the choice stays", async () => {
	await renderRouter(APP, { initialUrl: "/" });
	expect(await screen.findByText("Where do you want your lessons to run?")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("choose-phone"));
	expect(await (await inTab("teach")).findByText("On this phone")).toBeTruthy();
	expect(saved().chosen).toBe("onPhone");
});

it("a new learner can pair with a computer", async () => {
	await renderRouter(APP, { initialUrl: "/" });
	await fireEvent.press(await screen.findByTestId("choose-computer"));
	await pair();
	expect(await (await inTab("teach")).findByText("Connected · Studio")).toBeTruthy();
});

it("a choice that cannot be saved says so and stays on the first screen", async () => {
	mockSaveFails = true;
	await renderRouter(APP, { initialUrl: "/" });
	await fireEvent.press(await screen.findByTestId("choose-phone"));
	expect(await screen.findByText("The phone could not save your choice. Try again.")).toBeTruthy();
	expect(screen).toHavePathname("/welcome");
});

it("Settings moves lessons to a computer only after the pairing works, and back", async () => {
	setUp("onPhone");
	await renderRouter(APP, { initialUrl: "/where-lessons-run" });
	await fireEvent.press(await screen.findByTestId("mode-macRemote"));
	await screen.findByTestId("pairing-text");
	expect(saved().chosen).toBe("onPhone");
	await pair();
	expect(await screen.findByLabelText("On your computer, in use")).toBeTruthy();
	expect(saved().chosen).toBe("macRemote");

	await fireEvent.press(screen.getByTestId("mode-onPhone"));
	expect(await screen.findByLabelText("On this phone, in use")).toBeTruthy();
	// The pairing stays: back to the computer needs no new code.
	await fireEvent.press(screen.getByTestId("mode-macRemote"));
	await waitFor(() => expect(saved().chosen).toBe("macRemote"));
	expect(await screen.findByLabelText("On your computer, in use")).toBeTruthy();
});

it("a pairing that works with a choice that cannot be saved says what to do", async () => {
	setUp("onPhone");
	await renderRouter(APP, { initialUrl: "/where-lessons-run" });
	await fireEvent.press(await screen.findByTestId("mode-macRemote"));
	mockSaveFails = true;
	await pair();
	expect(await screen.findByText("The phone could not save your choice. Try again.")).toBeTruthy();
	mockSaveFails = false;
	await fireEvent.press(screen.getByTestId("mode-macRemote"));
	expect(await screen.findByLabelText("On your computer, in use")).toBeTruthy();
});
