/**
 * Slice L3: the "Due" section at the top of the Practice tab. It lists the
 * due steps of all lessons, makes the practice only on a tap, and has clear
 * messages for its error states (docs/practice/PLAN.md 6).
 */

import { router } from "expo-router";
import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import path from "node:path";
import { AppState } from "react-native";

import { clearLastKnownDue } from "@/lib/practice-due";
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
const DAY = 24 * 60 * 60 * 1000;

const step = (stepId: string, days: number, over: Record<string, unknown> = {}) => ({
	lessonChatId: "lesson-1",
	lessonTitle: "Fourier series",
	stepId,
	stepTitle: `Step ${stepId}`,
	level: "weak",
	dueAt: new Date(Date.now() + days * DAY).toISOString(),
	sessions: 1,
	...over,
});

let mac: FakeMac;
let offline: boolean;
/** "METHOD path" of each request that reached the computer. */
let requests: string[];
beforeEach(() => {
	clearLastKnownDue();
	jest.mocked(AppState.addEventListener).mockClear();
	mockKeychain.clear();
	mockKeychain.set("lh.connection.v1", pairedConnection());
	mac = new FakeMac();
	offline = false;
	requests = [];
	globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		if (offline) throw new TypeError("Network request failed");
		requests.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
		return mac.handle(url, init);
	}) as unknown as typeof fetch;
});

async function openTab() {
	await renderRouter(APP, { initialUrl: "/practice" });
	return inTab("practice");
}

it("lists the steps that are due today above the study days, and makes no practice before a tap", async () => {
	mac.practiceDue = [step("a", -2), step("b", 0), step("c", 1)];
	const tab = await openTab();
	expect(await tab.findByTestId("due-step-a")).toBeTruthy();
	expect(tab.getByTestId("due-text-a")).toHaveTextContent("Weak · Overdue by 2 days");
	expect(tab.getByTestId("due-text-b")).toHaveTextContent("Weak · Due today");
	expect(tab.queryByTestId("due-step-c")).toBeNull();
	expect(await tab.findByTestId("study-card")).toBeTruthy();
	expect(tab.getAllByTestId(/^(due|study)-card$/).map((n) => n.props.testID)).toEqual([
		"due-card",
		"study-card",
	]);
	expect(requests).not.toContain("POST /api/chats");
});

it("shows no section when no step is due", async () => {
	mac.practiceDue = [step("c", 1)];
	const tab = await openTab();
	expect(await tab.findByTestId("study-card")).toBeTruthy();
	await waitFor(() => expect(requests).toContain("GET /api/practice/due"));
	expect(tab.queryByTestId("due-card")).toBeNull();
});

it("shows 5 steps first, and all of them on a tap", async () => {
	mac.practiceDue = ["a", "b", "c", "d", "e", "f"].map((id, i) => step(id, i - 9));
	const tab = await openTab();
	expect(await tab.findByTestId("due-step-e")).toBeTruthy();
	expect(tab.queryByTestId("due-step-f")).toBeNull();
	await fireEvent.press(tab.getByTestId("due-more"));
	expect(tab.getByTestId("due-step-f")).toBeTruthy();
	expect(tab.getByTestId("due-more")).toHaveTextContent("Show fewer");
});

it("asks for an update when the computer has no due list (error state: older computer)", async () => {
	mac.practiceDue = { status: 403, body: { error: "Not allowed" } };
	const tab = await openTab();
	expect(await tab.findByTestId("due-error")).toHaveTextContent(
		"Update OrbiTutor on your computer to see your due practice.",
	);
});

it("shows a clear message for a server error, and Try again reads the list", async () => {
	mac.practiceDue = { status: 500, body: { error: "The practice data could not be read." } };
	const tab = await openTab();
	expect(await tab.findByTestId("due-error")).toHaveTextContent(
		"The computer could not read the practice data. Try again later.",
	);
	mac.practiceDue = [step("a", -2)];
	await fireEvent.press(tab.getByTestId("due-retry"));
	expect(await tab.findByTestId("due-step-a")).toBeTruthy();
	expect(tab.queryByTestId("due-error")).toBeNull();
});

it("shows a clear message for a body that is not valid", async () => {
	mac.practiceDue = { status: 200, body: { steps: "x" } };
	const tab = await openTab();
	expect(await tab.findByTestId("due-error")).toHaveTextContent(
		"The computer sent due practice that the phone cannot read. Update OrbiTutor on the computer.",
	);
});

/** The app goes to the background and comes back: the phone checks the connection. */
async function reopenApp() {
	const listeners = jest
		.mocked(AppState.addEventListener)
		.mock.calls.filter(([name]) => name === "change")
		.map(([, l]) => l);
	await act(async () => listeners.forEach((l) => l("background")));
	await act(async () => listeners.forEach((l) => l("active")));
}

it("keeps the last known list and turns practice off when the computer cannot be reached (error state)", async () => {
	mac.practiceDue = [step("a", -2)];
	const tab = await openTab();
	await tab.findByTestId("due-step-a");
	expect(tab.queryByTestId("due-updated")).toBeNull();
	offline = true;
	await reopenApp();
	expect(await tab.findByTestId("due-offline")).toHaveTextContent(
		"Practice needs your computer. Connect to it, and then try again.",
	);
	expect(tab.getByTestId("due-updated")).toHaveTextContent(/^Last updated .+\.$/);
	expect(tab.getByTestId("due-step-a")).toBeDisabled();
	await fireEvent.press(tab.getByTestId("due-step-a"));
	expect(requests).not.toContain("POST /api/chats");

	// The connection comes back: the list is read again.
	offline = false;
	mac.practiceDue = [step("b", 0)];
	await reopenApp();
	expect(await tab.findByTestId("due-step-b")).toBeTruthy();
	expect(tab.queryByTestId("due-offline")).toBeNull();
});

it("never shows the list of another pairing", async () => {
	mac.practiceDue = [step("a", -2)];
	const tab = await openTab();
	await tab.findByTestId("due-step-a");
	await screen.unmount();
	mockKeychain.set(
		"lh.connection.v1",
		pairedConnection().replaceAll("t".repeat(43), "u".repeat(43)),
	);
	offline = true;
	const next = await openTab();
	expect(await next.findByText("Connect to the computer to see your sessions.")).toBeTruthy();
	expect(next.queryByTestId("due-card")).toBeNull();
});

it("makes the practice of the step on a tap and opens it", async () => {
	mac.practiceDue = [step("a", -2)];
	const tab = await openTab();
	await fireEvent.press(await tab.findByTestId("due-step-a"));
	await waitFor(() => expect(requests).toContain("POST /api/chats"));
	const post = (globalThis.fetch as jest.Mock).mock.calls.find(
		([url, init]) => String(url).endsWith("/api/chats") && init?.method === "POST",
	);
	expect(JSON.parse(String(post![1].body))).toEqual({
		title: 'Practice the step "Step a" with me.',
		kind: "practice",
		practiceSource: { lessonChatId: "lesson-1", stepIds: ["a"] },
	});
	await waitFor(() => expect(screen).toHavePathname("/session/chat_1"));
});

it("says that a step left the plan and reads the list again (error state)", async () => {
	mac.practiceDue = [step("a", -2)];
	const tab = await openTab();
	const row = await tab.findByTestId("due-step-a");
	mac.practiceDue = [];
	mac.createAnswer = {
		status: 409,
		body: { error: "A step is no longer in the lesson plan. Open the plan again." },
	};
	await fireEvent.press(row);
	expect(await tab.findByTestId("due-start-error")).toHaveTextContent(
		/no longer in the lesson plan/,
	);
	await waitFor(() => expect(tab.queryByTestId("due-step-a")).toBeNull());
	await fireEvent.press(tab.getByTestId("due-start-error-close"));
	expect(tab.queryByTestId("due-card")).toBeNull();
	expect(screen).toHavePathname("/practice");
});

it("shows the setup message when the computer has no model (error state)", async () => {
	mac.practiceDue = [step("a", -2)];
	mac.createAnswer = {
		status: 503,
		body: { error: "No model configured", code: "models_not_configured", missing: ["strong"] },
	};
	const tab = await openTab();
	await fireEvent.press(await tab.findByTestId("due-step-a"));
	expect((await tab.findByTestId("due-start-error")).props.children).toMatch(/model/i);
	expect(screen).toHavePathname("/practice");
});

it("asks for an update when the route does not exist (error state: older computer, 404)", async () => {
	mac.practiceDue = { status: 404, body: { error: "Not found" } };
	const tab = await openTab();
	expect(await tab.findByTestId("due-error")).toHaveTextContent(
		"Update OrbiTutor on your computer to see your due practice.",
	);
});

it("drops a practiced step when its turn ends, and a deleted lesson when the session list changes", async () => {
	mac.practiceDue = [step("a", -3), step("b", -2), step("x", -1, { lessonChatId: "lesson-2" })];
	const tab = await openTab();
	await tab.findByTestId("due-step-x");
	await waitFor(() => expect(mac.eventListeners).toBeGreaterThan(0));
	mac.practiceDue = [step("b", -2), step("x", -1, { lessonChatId: "lesson-2" })];
	await act(async () => mac.emit("turn-settled", { chatId: "p" }));
	await waitFor(() => expect(tab.queryByTestId("due-step-a")).toBeNull());
	expect(tab.getByTestId("due-step-x")).toBeTruthy();
	mac.practiceDue = [step("b", -2)];
	await act(async () => mac.emit("chats-changed", {}));
	await waitFor(() => expect(tab.queryByTestId("due-step-x")).toBeNull());
	expect(tab.getByTestId("due-step-b")).toBeTruthy();
});

it("keeps the last known list with its time when a later read fails on the computer", async () => {
	mac.practiceDue = [step("a", -2)];
	const tab = await openTab();
	await tab.findByTestId("due-step-a");
	await waitFor(() => expect(mac.eventListeners).toBeGreaterThan(0));
	mac.practiceDue = { status: 500, body: { error: "The practice data could not be read." } };
	await act(async () => mac.emit("turn-settled", { chatId: "p" }));
	expect(await tab.findByTestId("due-error")).toBeTruthy();
	expect(tab.getByTestId("due-updated")).toHaveTextContent(/^Last updated .+\.$/);
	expect(tab.getByTestId("due-step-a")).toBeEnabled();
});

it("turns practice off when a read fails on the network before the phone knows that it is offline", async () => {
	mac.practiceDue = [step("a", -2)];
	const tab = await openTab();
	await tab.findByTestId("due-step-a");
	await waitFor(() => expect(mac.eventListeners).toBeGreaterThan(0));
	offline = true;
	await act(async () => mac.emit("turn-settled", { chatId: "p" }));
	expect(await tab.findByTestId("due-offline")).toHaveTextContent(
		/^Practice needs your computer\./,
	);
	expect(tab.getByTestId("due-step-a")).toBeDisabled();
	offline = false;
	await fireEvent.press(tab.getByTestId("due-retry"));
	await waitFor(() => expect(tab.getByTestId("due-step-a")).toBeEnabled());
	expect(tab.queryByTestId("due-offline")).toBeNull();
});

it("reads the list again on pull to refresh", async () => {
	mac.practiceDue = [step("a", -2)];
	const tab = await openTab();
	await tab.findByTestId("due-step-a");
	mac.practiceDue = [step("b", 0)];
	type Host = { props: Record<string, unknown>; parent: Host | null };
	let node: Host | null = screen.getByTestId("tab-practice") as unknown as Host;
	while (node && !node.props.refreshControl) node = node.parent;
	const control = node?.props.refreshControl as { props: { onRefresh: () => void } } | undefined;
	expect(control).toBeDefined();
	await act(async () => control!.props.onRefresh());
	expect(await tab.findByTestId("due-step-b")).toBeTruthy();
	expect(tab.queryByTestId("due-step-a")).toBeNull();
});

it("makes one practice for two fast taps, for the lesson of the row (two lessons with the same step id)", async () => {
	mac.practiceDue = [
		step("a", -2),
		step("a", -1, { lessonChatId: "lesson-2", lessonTitle: "Tides", stepTitle: "Uneven pull" }),
	];
	// The computer answers only after both taps.
	let answer!: () => void;
	const wait = new Promise<void>((resolve) => (answer = resolve));
	const posts: unknown[] = [];
	const reach = globalThis.fetch;
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (init?.method === "POST" && url.endsWith("/api/chats")) {
			posts.push(JSON.parse(String(init.body)).practiceSource);
			await wait;
		}
		return reach(url, init);
	}) as typeof fetch;
	const tab = await openTab();
	await waitFor(() => expect(tab.getAllByTestId("due-step-a")).toHaveLength(2));
	await fireEvent.press(tab.getAllByTestId("due-step-a")[1]!);
	await waitFor(() => expect(posts).toHaveLength(1));
	for (const row of tab.getAllByTestId("due-step-a")) expect(row).toBeDisabled();
	await fireEvent.press(tab.getAllByTestId("due-step-a")[0]!);
	await act(async () => answer());
	await waitFor(() => expect(screen).toHavePathname("/session/chat_1"));
	expect(posts).toEqual([{ lessonChatId: "lesson-2", stepIds: ["a"] }]);
});

it("does not open the practice after the learner left the tab during a slow start", async () => {
	mac.practiceDue = [step("a", -2)];
	let answer!: () => void;
	const wait = new Promise<void>((resolve) => (answer = resolve));
	const reach = globalThis.fetch;
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (init?.method === "POST" && url.endsWith("/api/chats")) await wait;
		return reach(url, init);
	}) as typeof fetch;
	const tab = await openTab();
	await fireEvent.press(await tab.findByTestId("due-step-a"));
	await act(async () => router.navigate("/graph"));
	expect(screen).toHavePathname("/graph");
	await act(async () => answer());
	await waitFor(() => expect(requests).toContain("POST /api/chats"));
	await act(async () => jest.advanceTimersByTimeAsync(50));
	expect(screen).toHavePathname("/graph");
});

it("reads the list again when the app comes back and the computer was never away", async () => {
	mac.practiceDue = [step("a", -2)];
	const tab = await openTab();
	await tab.findByTestId("due-step-a");
	// The learner practices step a on the computer; the phone's channel is closed.
	mac.practiceDue = [step("b", 0)];
	await reopenApp();
	expect(await tab.findByTestId("due-step-b")).toBeTruthy();
	expect(tab.queryByTestId("due-step-a")).toBeNull();
});

it("shows the new day when the app comes back the next morning", async () => {
	mac.practiceDue = [step("a", 0), step("b", 1)];
	const tab = await openTab();
	expect(await tab.findByTestId("due-text-a")).toHaveTextContent("Weak · Due today");
	expect(tab.queryByTestId("due-step-b")).toBeNull();
	const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + DAY);
	try {
		await reopenApp();
		expect(await tab.findByTestId("due-text-b")).toHaveTextContent("Weak · Due today");
		expect(tab.getByTestId("due-text-a")).toHaveTextContent("Weak · Overdue by 1 day");
	} finally {
		clock.mockRestore();
	}
});

it("makes one read for many events in a short time (a deleted folder)", async () => {
	mac.practiceDue = [step("a", -2)];
	const tab = await openTab();
	await tab.findByTestId("due-step-a");
	await act(async () => jest.advanceTimersByTimeAsync(1_000));
	const reads = () => requests.filter((r) => r === "GET /api/practice/due").length;
	const before = reads();
	mac.practiceDue = [];
	for (let i = 0; i < 6; i++) {
		await act(async () => mac.emit("chats-changed", {}));
		await act(async () => jest.advanceTimersByTimeAsync(5));
	}
	await waitFor(() => expect(tab.queryByTestId("due-card")).toBeNull());
	await act(async () => jest.advanceTimersByTimeAsync(1_000));
	expect(reads()).toBe(before + 1);
});

it("keeps the rows off after a practice opened, until the learner comes back", async () => {
	mac.practiceDue = [step("a", -2), step("b", -1)];
	const tab = await openTab();
	await fireEvent.press(await tab.findByTestId("due-step-b"));
	await waitFor(() => expect(screen).toHavePathname("/session/chat_1"));
	const starts = () => requests.filter((r) => r === "POST /api/chats").length;
	// The session slides in over the tab: the second tap hits another row.
	const under = screen.getByTestId("due-step-a", { includeHiddenElements: true });
	expect(under).toBeDisabled();
	await fireEvent.press(under);
	await act(async () => jest.advanceTimersByTimeAsync(5_000));
	expect(starts()).toBe(1);
	expect(screen.getByTestId("due-step-a", { includeHiddenElements: true })).toBeDisabled();
	await act(async () => router.back());
	expect(screen).toHavePathname("/practice");
	await waitFor(() => expect(screen.getByTestId("due-step-a")).toBeEnabled());
	await fireEvent.press(screen.getByTestId("due-step-a"));
	await waitFor(() => expect(starts()).toBe(2));
});

it("shows the start on the first row when two rows get a tap before the next render", async () => {
	mac.practiceDue = [step("a", -2), step("b", -1)];
	const reach = globalThis.fetch;
	globalThis.fetch = (async (url: string, init?: RequestInit) =>
		init?.method === "POST" && url.endsWith("/api/chats")
			? new Promise<Response>(() => {})
			: reach(url, init)) as typeof fetch;
	const tab = await openTab();
	const a = await tab.findByTestId("due-step-a");
	const b = tab.getByTestId("due-step-b");
	await act(async () => {
		void fireEvent.press(a);
		void fireEvent.press(b);
	});
	const busy = (id: string) => tab.getByTestId(id).props.accessibilityState.busy;
	expect([busy("due-step-a"), busy("due-step-b")]).toEqual([true, false]);
});
