/**
 * The phone's onboarding wizard in the real app shell (slice L8): welcome,
 * pair with a computer, dictation, first lesson. Skip and Back on each page,
 * the statuses in the phone's own Keychain record (D-029), "Run setup again"
 * in Settings, and the error states of issue L8. The Keychain is an in-memory
 * mock and the computer is a fake behind the pinned fetch.
 */
import { router } from "expo-router";
import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import path from "node:path";
import { Linking } from "react-native";

import { inTab } from "./helpers/tabs";

const mockKeychain = new Map<string, string>();
/** Keys whose write or read the Keychain refuses. */
const mockRefuseWrite = new Set<string>();
const mockRefuseRead = new Set<string>();
/** The Keychain options of the last write of each key. */
const mockWriteOptions = new Map<string, unknown>();
jest.mock("expo-secure-store", () => ({
	AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
	WHEN_UNLOCKED_THIS_DEVICE_ONLY: 2,
	getItemAsync: async (key: string) => {
		if (mockRefuseRead.has(key)) throw new Error("keychain refused: -25308");
		return mockKeychain.get(key) ?? null;
	},
	setItemAsync: async (key: string, value: string, options?: unknown) => {
		if (mockRefuseWrite.has(key)) throw new Error("keychain refused: -34018");
		mockKeychain.set(key, value);
		mockWriteOptions.set(key, options);
	},
	deleteItemAsync: async (key: string) => void mockKeychain.delete(key),
}));
jest.mock("expo-device", () => ({ deviceName: "Test iPhone" }));
jest.mock("expo-camera", () => ({
	CameraView: () => null,
	useCameraPermissions: () => [{ granted: false }, async () => ({ granted: false })],
}));

/** The fake computer: what /phone/v1/pair answers, or "offline" for no network.
 *  "allow": a protocol 3 computer that waits for "Allow this phone?". */
let mockPair: "ok" | "expired" | "offline" | "allow" | "slow" = "ok";
/** What /phone/v1/ping answers (401: the computer removed this phone). */
let mockPing = 200;
/** Ends a "slow" pairing answer. */
let mockFinishPair: (() => void) | null = null;
jest.mock("@/lib/native-pinned-fetch", () => ({
	nativePinnedFetch: () => async (url: string) => {
		if (mockPair === "offline") throw new TypeError("Network request failed");
		if (url.endsWith("/ping") && mockPing !== 200)
			return new Response(JSON.stringify({ error: "unknown device" }), { status: mockPing });
		if (url.endsWith("/pair") && mockPair === "slow")
			await new Promise<void>((resolve) => (mockFinishPair = resolve));
		if (mockPair === "allow" && /\/pair(\/[^/]+)?$/.test(url))
			return new Response(
				JSON.stringify({
					status: "pending",
					pairingId: "p".repeat(43),
					pollAfterMs: 0,
					expiresInMs: 60_000,
					protocol: 3,
				}),
				{ status: 202 },
			);
		if (url.endsWith("/pair") && mockPair === "expired")
			return new Response(JSON.stringify({ error: "bad code" }), { status: 401 });
		return new Response(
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
		);
	},
}));

/** The microphone permission that the native dictation module reports. */
let mockMic: "granted" | "denied" | "undetermined" = "undetermined";
/** The answer to the permission prompt. */
let mockMicAnswer = true;
/** The permission prompt fails. */
let mockMicThrows = false;
jest.mock("@/lib/native-dictation", () => ({
	nativeDictation: () => ({
		isSupported: () => true,
		microphonePermission: () => mockMic,
		requestMicrophone: async () => {
			if (mockMicThrows) throw new Error("native: no permission prompt");
			mockMic = mockMicAnswer ? "granted" : "denied";
			return mockMicAnswer;
		},
		status: async () => ({ engine: "speech", locale: "en_US", model: "installed" }),
		install: async () => {},
		start: async () => {},
		startFile: async () => {},
		startDeepgram: async () => {},
		stop: async () => {},
		cancel: async () => {},
		addListener: () => ({ remove: () => {} }),
	}),
}));

const APP = path.resolve(__dirname, "../src/app");
jest.setTimeout(30_000);
const RECORD = "lh.onboarding.v1";
const PAYLOAD = JSON.stringify({
	lh: 2,
	name: "Studio",
	urls: ["https://192.168.1.20:47821"],
	pin: `sha256/${"A".repeat(42)}Q=`,
	code: "c".repeat(24),
});
const CONNECTION = JSON.stringify({
	name: "Studio",
	urls: ["https://192.168.1.20:47821"],
	pin: `sha256/${"A".repeat(42)}Q=`,
	token: "t".repeat(43),
	deviceId: "dev_1",
	pairedAt: "2026-12-22T00:00:00.000Z",
});
const saved = () => JSON.parse(mockKeychain.get(RECORD) ?? "null");
const ALL_DONE = { welcome: "done", phone: "done", dictation: "done", lesson: "done" };

async function pair() {
	await fireEvent.changeText(await screen.findByTestId("pairing-text"), PAYLOAD);
	await fireEvent.press(screen.getByTestId("pair"));
}
const step = async (text: string) =>
	expect((await screen.findByTestId("onboarding-step")).props.children).toBe(text);

beforeEach(() => {
	mockKeychain.clear();
	mockRefuseWrite.clear();
	mockRefuseRead.clear();
	mockWriteOptions.clear();
	mockPair = "ok";
	mockPing = 200;
	mockFinishPair = null;
	mockMicThrows = false;
	mockMic = "undetermined";
	mockMicAnswer = true;
	jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it("a new learner goes through each page and starts the first lesson", async () => {
	await renderRouter(APP, { initialUrl: "/" });
	await step("Step 1 of 4");
	expect(screen.getByText("Welcome to OrbiTutor")).toBeTruthy();
	expect(screen.getByTestId("onboarding-back").props.accessibilityState.disabled).toBe(true);
	await fireEvent.press(screen.getByTestId("onboarding-next"));

	await step("Step 2 of 4");
	expect(screen.getByText("Pair with your computer")).toBeTruthy();
	// Next waits for the pairing; Skip does not.
	expect(screen.getByTestId("onboarding-needed")).toBeTruthy();
	expect(screen.getByTestId("onboarding-next").props.accessibilityState.disabled).toBe(true);
	await pair();

	// The pairing that works is the page's "done": the wizard goes on by itself.
	await step("Step 3 of 4");
	expect(screen.getByText("Dictation (optional)")).toBeTruthy();
	expect(screen.getByTestId("dictation-engine-on-device")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("onboarding-microphone"));
	expect(await screen.findByText("Microphone access is on.")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("onboarding-next"));

	await step("Step 4 of 4");
	expect(screen.queryByTestId("onboarding-no-computer")).toBeNull();
	expect(screen.getAllByText("Start your first lesson")).toHaveLength(2); // the title and the button
	await fireEvent.press(screen.getByTestId("onboarding-next"));
	expect(await screen.findByText("What do you want to learn?")).toBeTruthy();
	expect(saved()).toEqual({ v: 1, pages: ALL_DONE });
});

it("Skip on each page saves skipped, and an unpaired phone ends on the pairing screen", async () => {
	await renderRouter(APP, { initialUrl: "/" });
	for (const text of ["Step 1 of 4", "Step 2 of 4", "Step 3 of 4"]) {
		await step(text);
		await fireEvent.press(screen.getByTestId("onboarding-skip"));
	}
	await step("Step 4 of 4");
	expect(screen.getByTestId("onboarding-no-computer")).toBeTruthy();
	expect(
		screen.getByText("Pair with a computer before your first lesson. The next screen shows how."),
	).toBeTruthy();
	expect(screen.getByText("Finish setup")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("onboarding-skip"));
	expect(await screen.findByTestId("pairing-text")).toBeTruthy();
	expect(screen).toHavePathname("/pair");
	expect(saved().pages).toEqual({
		welcome: "skipped",
		phone: "skipped",
		dictation: "skipped",
		lesson: "skipped",
	});
});

it("Back opens the page before and saves nothing", async () => {
	await renderRouter(APP, { initialUrl: "/" });
	await fireEvent.press(await screen.findByTestId("onboarding-next"));
	await step("Step 2 of 4");
	await fireEvent.press(screen.getByTestId("onboarding-back"));
	await step("Step 1 of 4");
	expect(saved().pages).toEqual({ welcome: "done" });
});

it("an expired pairing code says so, and the page stays", async () => {
	mockPair = "expired";
	await renderRouter(APP, { initialUrl: "/" });
	await fireEvent.press(await screen.findByTestId("onboarding-next"));
	await pair();
	// In the footer, next to the buttons: a message below the Pair button can
	// be under the footer on a small phone (Simulator check, slice L8).
	expect(await screen.findByTestId("onboarding-pair-error")).toHaveTextContent(
		"The pairing code is not valid or has expired. Show a new QR code on the computer.",
	);
	expect(screen.queryByTestId("pair-error")).toBeNull();
	await step("Step 2 of 4");
	expect(saved().pages.phone).toBeUndefined();
	// Another page has no pairing message.
	await fireEvent.press(screen.getByTestId("onboarding-back"));
	await step("Step 1 of 4");
	expect(screen.queryByTestId("onboarding-pair-error")).toBeNull();
});

it("a pairing with no network says so, and the page stays", async () => {
	mockPair = "offline";
	await renderRouter(APP, { initialUrl: "/" });
	await fireEvent.press(await screen.findByTestId("onboarding-next"));
	await pair();
	expect(
		await screen.findByText(
			"The phone cannot reach Studio. Check that the phone and the computer are on the same Wi-Fi or both on Tailscale.",
		),
	).toBeTruthy();
	await step("Step 2 of 4");
});

it("a refused microphone says so and offers the iPhone settings", async () => {
	mockMicAnswer = false;
	const open = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
	mockKeychain.set(RECORD, JSON.stringify({ v: 1, pages: { welcome: "done", phone: "skipped" } }));
	await renderRouter(APP, { initialUrl: "/" });
	await step("Step 3 of 4");
	await fireEvent.press(screen.getByTestId("onboarding-microphone"));
	expect(await screen.findByText("Microphone access is off for OrbiTutor.")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("onboarding-open-settings"));
	expect(open).toHaveBeenCalled();
	// Dictation is optional: Next stays on.
	expect(screen.getByTestId("onboarding-next").props.accessibilityState.disabled).toBe(false);
});

it("a step that cannot be saved says so, and the page stays", async () => {
	mockRefuseWrite.add(RECORD);
	await renderRouter(APP, { initialUrl: "/" });
	await fireEvent.press(await screen.findByTestId("onboarding-next"));
	expect(await screen.findByText("The phone could not save this step. Try again.")).toBeTruthy();
	await step("Step 1 of 4");
});

it("a record that cannot be read does not show the wizard", async () => {
	mockRefuseRead.add(RECORD);
	await renderRouter(APP, { initialUrl: "/" });
	expect(await screen.findByTestId("pairing-text")).toBeTruthy();
	expect(screen.queryByTestId("onboarding-step")).toBeNull();
});

it("a restart in the middle opens the first page with no status", async () => {
	mockKeychain.set("lh.connection.v1", CONNECTION);
	mockKeychain.set(RECORD, JSON.stringify({ v: 1, pages: { welcome: "done", phone: "done" } }));
	await renderRouter(APP, { initialUrl: "/" });
	await step("Step 3 of 4");
});

it("a phone that was paired before the wizard existed does not see it", async () => {
	mockKeychain.set("lh.connection.v1", CONNECTION);
	await renderRouter(APP, { initialUrl: "/" });
	expect(await (await inTab("teach")).findByText("Connected · Studio")).toBeTruthy();
	expect(screen.queryByTestId("onboarding-step")).toBeNull();
});

it("the pairing page of a paired phone says so, and Next is on", async () => {
	mockKeychain.set("lh.connection.v1", CONNECTION);
	mockKeychain.set(RECORD, JSON.stringify({ v: 1, pages: { welcome: "done" } }));
	await renderRouter(APP, { initialUrl: "/" });
	await step("Step 2 of 4");
	expect(await screen.findByText("This phone is paired with Studio.")).toBeTruthy();
	expect(screen.queryByTestId("pairing-text")).toBeNull();
	expect(screen.getByTestId("onboarding-next").props.accessibilityState.disabled).toBe(false);
});

it("Run setup again in Settings opens the wizard at its first page, and Finish goes back", async () => {
	mockKeychain.set("lh.connection.v1", CONNECTION);
	mockKeychain.set(RECORD, JSON.stringify({ v: 1, pages: ALL_DONE }));
	await renderRouter(APP, { initialUrl: "/settings" });
	await fireEvent.press(await screen.findByTestId("settings-run-setup"));
	await step("Step 1 of 4");
	for (let i = 0; i < 4; i++) await fireEvent.press(screen.getByTestId("onboarding-skip"));
	await waitFor(() => expect(screen).toHavePathname("/settings"));
	expect(saved().pages.lesson).toBe("skipped");
});

describe("lessons on this phone", () => {
	beforeEach(() => {
		mockKeychain.set(
			"lh.flags.v1",
			JSON.stringify({ v: 1, overrides: { onPhone: true }, chosen: "onPhone" }),
		);
		mockKeychain.set(RECORD, JSON.stringify({ v: 1, pages: ALL_DONE }));
	});

	it("a Deepgram key that fails its check is not saved", async () => {
		await renderRouter(APP, { initialUrl: "/settings" });
		await fireEvent.press(await screen.findByTestId("settings-run-setup"));
		await fireEvent.press(await screen.findByTestId("onboarding-next"));
		await fireEvent.press(await screen.findByTestId("onboarding-next"));
		await step("Step 3 of 4");
		await fireEvent.press(await screen.findByTestId("key-DEEPGRAM_API_KEY"));
		await fireEvent.changeText(screen.getByTestId("key-DEEPGRAM_API_KEY-field"), "short");
		await fireEvent.press(screen.getByTestId("key-DEEPGRAM_API_KEY-save"));
		expect(
			await screen.findByText(
				"This is not a complete key. Copy the full key, and then paste it again.",
			),
		).toBeTruthy();
		await act(async () => {});
		expect(mockKeychain.get("lh.keys.v1") ?? "").not.toContain("DEEPGRAM");
	});

	it("the lesson page starts a lesson on this phone with no computer", async () => {
		await renderRouter(APP, { initialUrl: "/settings" });
		await fireEvent.press(await screen.findByTestId("settings-run-setup"));
		for (let i = 0; i < 3; i++) await fireEvent.press(await screen.findByTestId("onboarding-skip"));
		await step("Step 4 of 4");
		expect(screen.queryByTestId("onboarding-no-computer")).toBeNull();
	});
});

describe("more error states and ends (tester)", () => {
	it("saves the record only on this device, after the first unlock (D-029)", async () => {
		await renderRouter(APP, { initialUrl: "/" });
		await fireEvent.press(await screen.findByTestId("onboarding-next"));
		await step("Step 2 of 4");
		// The mock gives AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY the value 1.
		expect(mockWriteOptions.get(RECORD)).toEqual({ keychainAccessible: 1 });
	});

	it("after a refused code, Skip stays on and moves to the next page", async () => {
		mockPair = "expired";
		await renderRouter(APP, { initialUrl: "/" });
		await fireEvent.press(await screen.findByTestId("onboarding-next"));
		await pair();
		expect(await screen.findByTestId("onboarding-pair-error")).toBeTruthy();
		expect(screen.getByTestId("onboarding-skip").props.accessibilityState.disabled).toBe(false);
		await fireEvent.press(screen.getByTestId("onboarding-skip"));
		await step("Step 3 of 4");
		expect(saved().pages).toEqual({ welcome: "done", phone: "skipped" });
	});

	it("Cancel of the Allow wait shows no message, and the page is ready for a new code", async () => {
		mockPair = "allow";
		await renderRouter(APP, { initialUrl: "/" });
		await fireEvent.press(await screen.findByTestId("onboarding-next"));
		await fireEvent.changeText(
			await screen.findByTestId("pairing-text"),
			PAYLOAD.replace('"lh":2', '"lh":3'),
		);
		await fireEvent.press(screen.getByTestId("pair"));
		expect(await screen.findByText("Confirm on the computer: click Allow.")).toBeTruthy();
		await fireEvent.press(screen.getByTestId("pair-cancel"));
		expect(await screen.findByTestId("pairing-text")).toBeTruthy();
		expect(screen.queryByTestId("onboarding-pair-error")).toBeNull();
		expect(screen.queryByTestId("onboarding-error")).toBeNull();
		await step("Step 2 of 4");
		expect(saved().pages.phone).toBeUndefined();
		expect(mockKeychain.has("lh.connection.v1")).toBe(false);
	});

	it("a pairing that works but cannot be saved says so; the page stays and Next saves it", async () => {
		mockKeychain.set(RECORD, JSON.stringify({ v: 1, pages: { welcome: "done" } }));
		mockRefuseWrite.add(RECORD);
		await renderRouter(APP, { initialUrl: "/" });
		await step("Step 2 of 4");
		await pair();
		expect(await screen.findByText("The phone could not save this step. Try again.")).toBeTruthy();
		await step("Step 2 of 4");
		expect(await screen.findByText("This phone is paired with Studio.")).toBeTruthy();
		expect(saved().pages.phone).toBeUndefined();
		// The Keychain works again: Next saves the page, and the message goes.
		mockRefuseWrite.clear();
		await fireEvent.press(screen.getByTestId("onboarding-next"));
		await step("Step 3 of 4");
		expect(screen.queryByTestId("onboarding-error")).toBeNull();
		expect(saved().pages.phone).toBe("done");
	});

	it("Back removes the save message", async () => {
		mockKeychain.set(RECORD, JSON.stringify({ v: 1, pages: { welcome: "done" } }));
		mockRefuseWrite.add(RECORD);
		await renderRouter(APP, { initialUrl: "/" });
		await step("Step 2 of 4");
		await fireEvent.press(screen.getByTestId("onboarding-skip"));
		expect(await screen.findByTestId("onboarding-error")).toBeTruthy();
		await fireEvent.press(screen.getByTestId("onboarding-back"));
		await step("Step 1 of 4");
		expect(screen.queryByTestId("onboarding-error")).toBeNull();
	});

	it("a record that cannot be read: Run setup again in Settings still opens the wizard", async () => {
		mockKeychain.set("lh.connection.v1", CONNECTION);
		mockRefuseRead.add(RECORD);
		await renderRouter(APP, { initialUrl: "/" });
		expect(await (await inTab("teach")).findByText("Connected · Studio")).toBeTruthy();
		expect(screen.queryByTestId("onboarding-step")).toBeNull();
		await act(() => router.push("/settings"));
		await fireEvent.press(await screen.findByTestId("settings-run-setup"));
		await step("Step 1 of 4");
		await fireEvent.press(screen.getByTestId("onboarding-next"));
		await step("Step 2 of 4");
		expect(saved().pages).toEqual({ welcome: "done" });
	});

	it("a microphone that is already off shows the message at once", async () => {
		mockMic = "denied";
		mockKeychain.set(
			RECORD,
			JSON.stringify({ v: 1, pages: { welcome: "done", phone: "skipped" } }),
		);
		await renderRouter(APP, { initialUrl: "/" });
		await step("Step 3 of 4");
		expect(await screen.findByText("Microphone access is off for OrbiTutor.")).toBeTruthy();
		expect(screen.queryByTestId("onboarding-microphone")).toBeNull();
		expect(screen.getByTestId("onboarding-open-settings")).toBeTruthy();
	});

	it("a permission prompt that fails shows the microphone as off, and Next stays on", async () => {
		mockMicThrows = true;
		mockKeychain.set(
			RECORD,
			JSON.stringify({ v: 1, pages: { welcome: "done", phone: "skipped" } }),
		);
		await renderRouter(APP, { initialUrl: "/" });
		await step("Step 3 of 4");
		await fireEvent.press(screen.getByTestId("onboarding-microphone"));
		expect(await screen.findByText("Microphone access is off for OrbiTutor.")).toBeTruthy();
		expect(screen.queryByText(/native: no permission prompt/)).toBeNull();
		expect(screen.getByTestId("onboarding-next").props.accessibilityState.disabled).toBe(false);
	});

	it("a phone that chose where lessons run before the wizard existed does not see it", async () => {
		mockKeychain.set(
			"lh.flags.v1",
			JSON.stringify({ v: 1, overrides: { onPhone: true }, chosen: "macRemote" }),
		);
		await renderRouter(APP, { initialUrl: "/" });
		// Not paired, with a choice: the first screen opens as before the wizard.
		expect(await screen.findByText("Where do you want your lessons to run?")).toBeTruthy();
		expect(screen).toHavePathname("/welcome");
		expect(screen.queryByTestId("onboarding-step")).toBeNull();
	});

	it("Run setup again on a paired phone: Next on each page starts a lesson", async () => {
		mockKeychain.set("lh.connection.v1", CONNECTION);
		mockKeychain.set(RECORD, JSON.stringify({ v: 1, pages: ALL_DONE }));
		await renderRouter(APP, { initialUrl: "/settings" });
		await fireEvent.press(await screen.findByTestId("settings-run-setup"));
		for (const text of ["Step 1 of 4", "Step 2 of 4", "Step 3 of 4"]) {
			await step(text);
			await fireEvent.press(screen.getByTestId("onboarding-next"));
		}
		await step("Step 4 of 4");
		await fireEvent.press(screen.getByTestId("onboarding-next"));
		expect(await screen.findByText("What do you want to learn?")).toBeTruthy();
		expect(screen).toHavePathname("/new-session");
	});

	it("the first run: a phone that pairs and then skips the lesson page opens the home screen", async () => {
		await renderRouter(APP, { initialUrl: "/" });
		await fireEvent.press(await screen.findByTestId("onboarding-next"));
		await pair();
		await step("Step 3 of 4");
		await fireEvent.press(screen.getByTestId("onboarding-skip"));
		await step("Step 4 of 4");
		await fireEvent.press(screen.getByTestId("onboarding-skip"));
		expect(await (await inTab("teach")).findByText("Connected · Studio")).toBeTruthy();
		expect(screen).toHavePathname("/");
		expect(screen.queryByTestId("onboarding-step")).toBeNull();
		expect(saved().pages).toEqual({
			welcome: "done",
			phone: "done",
			dictation: "skipped",
			lesson: "skipped",
		});
	});
});

describe("review fixes", () => {
	it("a phone that was paired before the wizard existed and is then removed opens the pairing screen", async () => {
		mockKeychain.set("lh.connection.v1", CONNECTION);
		mockPing = 401;
		await renderRouter(APP, { initialUrl: "/" });
		expect(await screen.findByTestId("removed-message")).toHaveTextContent(
			"This phone was removed on the computer. Pair again.",
		);
		expect(screen).toHavePathname("/pair");
		expect(screen.queryByTestId("onboarding-step")).toBeNull();
	});

	it("a phone that was set up before the wizard existed gets each page as skipped, so a later start is no first start", async () => {
		mockKeychain.set("lh.connection.v1", CONNECTION);
		await renderRouter(APP, { initialUrl: "/" });
		await waitFor(() =>
			expect(saved()).toEqual({
				v: 1,
				pages: { welcome: "skipped", phone: "skipped", dictation: "skipped", lesson: "skipped" },
			}),
		);
	});

	it("the first run: Start your first lesson keeps the home screen below it", async () => {
		await renderRouter(APP, { initialUrl: "/" });
		await fireEvent.press(await screen.findByTestId("onboarding-next"));
		await pair();
		await step("Step 3 of 4");
		await fireEvent.press(screen.getByTestId("onboarding-skip"));
		await step("Step 4 of 4");
		await fireEvent.press(screen.getByTestId("onboarding-next"));
		expect(await screen.findByText("What do you want to learn?")).toBeTruthy();
		expect(router.canGoBack()).toBe(true);
	});

	it("a pairing that ends after the learner skipped the page does not save it again", async () => {
		mockPair = "slow";
		await renderRouter(APP, { initialUrl: "/" });
		await fireEvent.press(await screen.findByTestId("onboarding-next"));
		await pair();
		await waitFor(() => expect(mockFinishPair).not.toBeNull());
		await fireEvent.press(screen.getByTestId("onboarding-skip"));
		await step("Step 3 of 4");
		await act(async () => mockFinishPair!());
		await act(async () => {});
		await step("Step 3 of 4");
		expect(saved().pages).toEqual({ welcome: "done", phone: "skipped" });
	});

	it("the microphone status follows a change in the iPhone settings", async () => {
		mockMic = "denied";
		const listeners: ((state: string) => void)[] = [];
		const { AppState } = jest.requireActual("react-native");
		jest.spyOn(AppState, "addEventListener").mockImplementation((...args: unknown[]) => {
			const [type, fn] = args as [string, (state: string) => void];
			if (type === "change") listeners.push(fn);
			return { remove: () => {} };
		});
		mockKeychain.set(
			RECORD,
			JSON.stringify({ v: 1, pages: { welcome: "done", phone: "skipped" } }),
		);
		await renderRouter(APP, { initialUrl: "/" });
		expect(await screen.findByText("Microphone access is off for OrbiTutor.")).toBeTruthy();
		mockMic = "granted";
		await act(async () => listeners.forEach((fn) => fn("active")));
		expect(await screen.findByText("Microphone access is on.")).toBeTruthy();
	});
});
