/** Appearance, General and the paired computer in the real app shell (issue 12 E4). */
import { act, fireEvent, renderRouter, screen } from "expo-router/testing-library";
import path from "node:path";
import { Alert, Appearance, Linking, StyleSheet } from "react-native";

import { Markdown } from "@/components/markdown";
import { ContinueCardFrame, ShelfSectionView } from "@/components/shelf";
import { startAppearance } from "@/lib/appearance";
import { paletteOf } from "@/lib/palette";
import type { ChatListItem } from "@/lib/shared";

const mockKeychain = new Map<string, string>();
const mockFails = { save: false, read: false, forget: false };
jest.mock("expo-secure-store", () => ({
	getItem: (key: string) => {
		if (mockFails.read) throw new Error("keychain refused: -25308");
		return mockKeychain.get(key) ?? null;
	},
	setItem: (key: string, value: string) => {
		if (mockFails.save) throw new Error("keychain refused: -34018");
		mockKeychain.set(key, value);
	},
	getItemAsync: async (key: string) => mockKeychain.get(key) ?? null,
	setItemAsync: async (key: string, value: string) => void mockKeychain.set(key, value),
	deleteItemAsync: async (key: string) => {
		if (mockFails.forget) throw new Error("keychain refused: -34018");
		mockKeychain.delete(key);
	},
}));
jest.mock("expo-device", () => ({ deviceName: "Test iPhone" }));
jest.mock("expo-camera", () => ({
	CameraView: () => null,
	useCameraPermissions: () => [{ granted: false }, async () => ({ granted: false })],
}));
jest.mock("@/lib/native-pinned-fetch", () => ({
	nativePinnedFetch: () => async () => {
		throw new TypeError("Network request failed");
	},
}));

const APP = path.resolve(__dirname, "../src/app");
const KEY = "lh.appearance.v1";
jest.setTimeout(20_000);
const saved = () => JSON.parse(mockKeychain.get(KEY)!);
const open = (url: string) => renderRouter(APP, { initialUrl: url });
const isSelected = (id: string) => screen.getByTestId(id).props.accessibilityState.selected;

let setColorScheme: jest.SpyInstance;
beforeEach(() => {
	mockKeychain.clear();
	Object.assign(mockFails, { save: false, read: false, forget: false });
	mockKeychain.set(
		"lh.connection.v1",
		JSON.stringify({
			name: "Studio",
			urls: ["https://192.168.1.20:47821"],
			pin: `sha256/${"A".repeat(42)}Q=`,
			token: "t".repeat(43),
			deviceId: "dev_1",
			pairedAt: "2026-11-14T00:00:00.000Z",
		}),
	);
	jest.spyOn(console, "warn").mockImplementation(() => {});
	setColorScheme = jest.spyOn(Appearance, "setColorScheme").mockImplementation(() => {});
	startAppearance();
});
afterEach(() => jest.restoreAllMocks());

it("a theme changes the app, also with a paired computer, and stays", async () => {
	await open("/appearance");
	await screen.findByTestId("theme-iphone");
	expect(isSelected("theme-iphone")).toBe(true);

	await fireEvent.press(screen.getByTestId("theme-catppuccin-mocha"));
	expect(isSelected("theme-catppuccin-mocha")).toBe(true);
	expect(StyleSheet.flatten(screen.getByText("Reading font size").props.style).color).toBe(
		paletteOf("catppuccin-mocha").text,
	);
	expect(setColorScheme).toHaveBeenLastCalledWith("dark");

	await act(async () => startAppearance());
	expect(saved().theme).toBe("catppuccin-mocha");
	await fireEvent.press(screen.getByTestId("theme-iphone"));
	expect(setColorScheme).toHaveBeenLastCalledWith("auto");
	expect(saved().theme).toBeUndefined();
});

it("All themes has each desktop theme", async () => {
	await open("/appearance");
	await fireEvent.press(await screen.findByTestId("all-themes"));
	await fireEvent.changeText(screen.getByTestId("themes-search"), "dawn");
	await fireEvent.press(screen.getByTestId("themes-rose-pine-dawn"));
	expect(saved().theme).toBe("rose-pine-dawn");
	expect(setColorScheme).toHaveBeenLastCalledWith("light");
	expect(screen.getByTestId("all-themes")).toHaveTextContent(/Rosé Pine Dawn/);
});

it("the reading font size changes the lesson text, inside the desktop's limits", async () => {
	mockKeychain.set(KEY, JSON.stringify({ proseFontSize: 23 }));
	startAppearance();
	await open("/appearance");
	await fireEvent.press(await screen.findByTestId("reading-larger"));
	expect(screen.getByText("24px")).toBeTruthy();
	expect(screen.getByTestId("reading-larger")).toBeDisabled();

	await screen.rerender(<Markdown text="Tides" style={{ fontSize: 16, lineHeight: 24 }} />);
	expect(StyleSheet.flatten(screen.getByText("Tides").props.style)).toMatchObject({
		fontSize: 24,
		lineHeight: 36,
	});
});

it("the switches save", async () => {
	await open("/appearance");
	await act(async () =>
		fireEvent(await screen.findByTestId("session-serif"), "valueChange", false),
	);
	await act(async () => fireEvent(screen.getByTestId("compact-list"), "valueChange", true));
	expect(saved()).toMatchObject({ sessionNameSerif: false, compactSessionList: true });

	const chat = { id: "c1", title: "Tides", busy: false } as ChatListItem;
	const ids = { card: "card", badge: "badge", line: "line", button: "go" };
	await screen.rerender(
		<>
			<ContinueCardFrame heading="Continue" chat={chat} badge="" line="" ids={ids} />
			<ShelfSectionView label="Today" testID="s" sessions={[chat]} countOf={() => undefined} />
		</>,
	);
	const [name, row] = screen.getAllByText("Tides");
	expect(StyleSheet.flatten(name!.props.style).fontFamily).toBe("Source Sans 3");
	expect(row!.props.numberOfLines).toBe(1);
});

it("a choice that cannot be saved says so, and the old look stays", async () => {
	await open("/appearance");
	mockFails.save = true;
	await fireEvent.press(await screen.findByTestId("theme-classic"));
	expect(screen.getByTestId("settings-error")).toHaveTextContent(
		"The phone could not save this setting. Check the free space, and then try again.",
	);
	expect(isSelected("theme-iphone")).toBe(true);
	mockFails.save = false;
	await fireEvent.press(screen.getByTestId("theme-classic"));
	expect(screen.queryByTestId("settings-error")).toBeNull();
	expect(isSelected("theme-classic")).toBe(true);
});

it.each([
	["damaged text", "{", false],
	["wrong values", JSON.stringify({ theme: 7, proseFontSize: "big" }), false],
	["a theme that is not in this version", JSON.stringify({ theme: "gone" }), false],
	["a Keychain that does not answer", "{}", true],
])("%s: the standard look", async (_name, record, readFails) => {
	mockKeychain.set(KEY, record);
	mockFails.read = readFails;
	startAppearance();
	await open("/appearance");
	await screen.findByTestId("theme-iphone");
	expect(isSelected("theme-iphone")).toBe(true);
	expect(screen.getByText("16px")).toBeTruthy();
});

it("General shows the version, and a link that does not open says so", async () => {
	const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
	jest.spyOn(Linking, "openURL").mockRejectedValue(new Error("no browser"));
	await open("/general");
	expect(await screen.findByText(/^Version /)).toBeTruthy();
	expect(screen.getByText("The App Store updates OrbiTutor.")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("release-notes"));
	expect(alert).toHaveBeenCalledWith("Could not open the link.");
});

it("a pairing that cannot be deleted says so and stays; the computer can be off", async () => {
	const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
	mockFails.forget = true;
	await open("/where-lessons-run");
	await fireEvent.press(await screen.findByTestId("forget"));
	expect(await screen.findByText("Not connected")).toBeTruthy();
	const buttons = alert.mock.calls[0]![2]!;
	await act(async () => buttons.find((b) => b.text === "Forget")!.onPress!());
	expect(
		await screen.findByText("The phone could not forget this computer. Try again."),
	).toBeTruthy();
	expect(mockKeychain.has("lh.connection.v1")).toBe(true);
});
