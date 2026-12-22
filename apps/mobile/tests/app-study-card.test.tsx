/**
 * Slice L6: the study card at the top of the Practice tab. It shows the
 * study days, the rest days, the month calendar and the counts, sends the
 * phone's time zone, and has clear messages for its error states.
 */

import { act, renderRouter, waitFor } from "expo-router/testing-library";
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
beforeEach(() => {
	mockKeychain.clear();
	mockKeychain.set("lh.connection.v1", pairedConnection());
	mac = new FakeMac();
	globalThis.fetch = jest.fn(mac.handle) as unknown as typeof fetch;
});

const summary = (over: Record<string, unknown> = {}) => ({
	timeZone: "Europe/Berlin",
	timeZoneFallback: false,
	today: "2026-12-21",
	streak: 4,
	studiedToday: true,
	restDaysLeft: 1,
	restDaysPerWeek: 2,
	studyDays: 9,
	calendar: {
		month: "2026-12",
		leadingBlanks: 1,
		days: [
			{ date: "2026-12-20", count: 20, shade: 3, future: false },
			{ date: "2026-12-21", count: 2, shade: 1, future: false },
			{ date: "2026-12-22", count: 0, shade: 0, future: true },
		],
	},
	counts: {
		week: { lessonsStarted: 1, practiceSessions: 2, problemsSolved: 3 },
		total: { lessonsStarted: 4, practiceSessions: 5, problemsSolved: 6 },
	},
	...over,
});

it("shows the study days, the rest days, the calendar and the counts", async () => {
	mac.studySummary = summary();
	await renderRouter(APP, { initialUrl: "/practice" });
	const tab = await inTab("practice");
	expect(await tab.findByTestId("study-streak")).toHaveTextContent("4 study days");
	expect(tab.getAllByTestId("study-line").map((n) => n.props.children)).toEqual([
		"1 rest day left this week",
		"You studied today.",
	]);
	expect(tab.getByTestId("study-month")).toHaveTextContent("December 2026");
	expect(tab.getAllByTestId("study-blank")).toHaveLength(1);
	expect(tab.getByTestId("study-day-2026-12-20").props.accessibilityLabel).toBe(
		"20 December: 20 activities",
	);
	expect(tab.getByTestId("study-day-2026-12-22").props.accessibilityLabel).toBe("22 December");
	expect(tab.getByTestId("study-count-problemsSolved")).toHaveTextContent(
		/Problems solved\s*3\s*6/,
	);
	// The phone sends its own IANA time zone name.
	expect(mac.studyTimeZones[0]).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
});

it("shows no loss text when there is no run", async () => {
	mac.studySummary = summary({ streak: 0, studiedToday: false, restDaysLeft: 2 });
	await renderRouter(APP, { initialUrl: "/practice" });
	const tab = await inTab("practice");
	expect(await tab.findByTestId("study-streak")).toHaveTextContent("0 study days");
	expect(tab.getAllByTestId("study-line").map((n) => n.props.children)).toEqual([
		"A lesson message or a practice problem makes a study day.",
	]);
	expect(tab.queryByText(/lost|lose|broke|missed/i)).toBeNull();
});

it("says that the days use UTC when the computer did not know the time zone", async () => {
	mac.studySummary = summary({ timeZone: "UTC", timeZoneFallback: true });
	await renderRouter(APP, { initialUrl: "/practice" });
	const tab = await inTab("practice");
	expect(
		await tab.findByText("The days use UTC, because the time zone of this device is not known."),
	).toBeTruthy();
});

it("asks for an update when the computer has no study route (an older computer)", async () => {
	mac.studySummary = 403;
	await renderRouter(APP, { initialUrl: "/practice" });
	const tab = await inTab("practice");
	expect(await tab.findByTestId("study-error")).toHaveTextContent(
		"Update OrbiTutor on your computer to see your study days.",
	);
	expect(tab.queryByText(/available only on the desktop/)).toBeNull();
});

it("shows a clear message for a body that is not valid, with no raw text", async () => {
	mac.studySummary = { streak: "four" };
	await renderRouter(APP, { initialUrl: "/practice" });
	const tab = await inTab("practice");
	expect(await tab.findByTestId("study-error")).toHaveTextContent(
		"The computer sent study days that are not valid.",
	);
});

it("keeps the last data and reads again when a turn ends on the computer", async () => {
	mac.studySummary = summary({ streak: 4 });
	await renderRouter(APP, { initialUrl: "/practice" });
	const tab = await inTab("practice");
	expect(await tab.findByTestId("study-streak")).toHaveTextContent("4 study days");
	await waitFor(() => expect(mac.eventListeners).toBeGreaterThan(0));
	mac.studySummary = summary({ streak: 5 });
	await act(async () => mac.emit("turn-settled", { chatId: "x" }));
	await waitFor(() => expect(tab.getByTestId("study-streak")).toHaveTextContent("5 study days"));
	// A later error keeps the last data on the card.
	const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
	mac.studySummary = 500;
	await act(async () => mac.emit("turn-settled", { chatId: "x" }));
	expect(await tab.findByTestId("study-error")).toBeTruthy();
	expect(tab.getByTestId("study-streak")).toHaveTextContent("5 study days");
	warn.mockRestore();
});
