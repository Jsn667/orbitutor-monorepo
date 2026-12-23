/**
 * The pull spinner of the tabs shows only for a pull of the learner. A read
 * in the background does not show it: the spinner pushes the rows down under
 * the finger (final check of the learning features).
 */
import { act, renderRouter, screen, waitFor, within } from "expo-router/testing-library";
import path from "node:path";

import { clearLastKnownDue } from "@/lib/practice-due";
import { FakeMac, pairedConnection } from "./helpers/fake-mac";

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
/** The path of the read that waits, and the number of its requests. */
let held: string | null;
let waiting: (() => void)[];
beforeEach(() => {
	clearLastKnownDue();
	mockKeychain.clear();
	mockKeychain.set("lh.connection.v1", pairedConnection());
	mac = new FakeMac();
	held = null;
	waiting = [];
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (held !== null && new URL(url).pathname === held && (init?.method ?? "GET") === "GET")
			await new Promise<void>((resolve) => waiting.push(resolve));
		return mac.handle(url, init);
	}) as unknown as typeof fetch;
});
const release = async () => {
	held = null;
	await act(async () => waiting.splice(0).forEach((go) => go()));
};

type Host = { props: Record<string, unknown>; parent: Host | null };
function pull(testID: string) {
	let node: Host | null = screen.getByTestId(testID) as unknown as Host;
	while (node && !node.props.refreshControl) node = node.parent;
	return (node!.props.refreshControl as { props: { refreshing: boolean; onRefresh: () => void } })
		.props;
}

it.each([
	["Teach", "/", "tab-teach", "/api/chats", "sessions-note"],
	["Practice", "/practice", "tab-practice", "/api/chats", "sessions-note"],
	["Graph", "/graph", "tab-graph", "/api/graph", "graph-empty"],
	["Chains", "/graph/chains", "chains-screen", "/api/graph", "chains-graph-empty"],
])(
	"%s: a background read shows no spinner, a pull shows it",
	async (_name, url, root, read, ready) => {
		await renderRouter(APP, { initialUrl: url });
		const scope = within(await screen.findByTestId(root));
		await waitFor(() => expect(scope.getByTestId(ready)).toHaveTextContent(/Start a/));
		await waitFor(() => expect(mac.eventListeners).toBeGreaterThan(0));

		held = read;
		await act(async () => mac.emit("chats-changed", {}));
		await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
		expect(pull(root).refreshing).toBe(false);
		await release();

		held = read;
		await act(async () => pull(root).onRefresh());
		expect(pull(root).refreshing).toBe(true);
		await release();
		await waitFor(() => expect(pull(root).refreshing).toBe(false));
		// The next background read shows no spinner again.
		held = read;
		await act(async () => mac.emit("chats-changed", {}));
		await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
		expect(pull(root).refreshing).toBe(false);
		await release();
	},
);

it("keeps the spinner until the pull's own read ends, when a background read ends first", async () => {
	await renderRouter(APP, { initialUrl: "/practice" });
	const scope = within(await screen.findByTestId("tab-practice"));
	await waitFor(() => expect(scope.getByTestId("sessions-note")).toHaveTextContent(/Start a/));
	await waitFor(() => expect(mac.eventListeners).toBeGreaterThan(0));
	held = "/api/chats";
	await act(async () => mac.emit("chats-changed", {}));
	await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
	const background = waiting.splice(0);
	await act(async () => pull("tab-practice").onRefresh());
	await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
	await act(async () => background.forEach((go) => go()));
	await act(async () => jest.advanceTimersByTimeAsync(50));
	expect(pull("tab-practice").refreshing).toBe(true);
	await release();
	await waitFor(() => expect(pull("tab-practice").refreshing).toBe(false));
});
