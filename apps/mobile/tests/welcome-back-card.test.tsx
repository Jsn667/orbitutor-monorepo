/**
 * Slice L5 on the phone: the welcome back card (src/components/
 * welcome-back-card.tsx, docs/practice/PLAN.md 4.8) and its error states.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { AppState, Keyboard, StyleSheet, type AppStateStatus } from "react-native";

import { WelcomeBackCard } from "@/components/welcome-back-card";
import { MacFetchContext } from "@/lib/connection-context";
import { createFlagStore, type ModeId } from "@/lib/feature-flags";
import { FlagsProvider } from "@/lib/flags-context";
import { projectView, type LhMessage, type PlanTree } from "@/lib/shared";

const mockKeychain = new Map<string, string>();
let mockKeychainFails = false;
jest.mock("expo-secure-store", () => ({
	AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
	getItemAsync: async (key: string) => {
		if (mockKeychainFails) throw new Error("keychain");
		return mockKeychain.get(key) ?? null;
	},
	setItemAsync: async (key: string, value: string) => {
		if (mockKeychainFails) throw new Error("keychain");
		mockKeychain.set(key, value);
	},
}));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
	router: { push: (to: unknown) => mockPush(to) },
	useFocusEffect: () => {},
}));

const mockWindow = { width: 402, height: 874, scale: 3, fontScale: 1 };
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
	__esModule: true,
	default: () => mockWindow,
}));

const DAY = 86_400_000;
const tree = {
	version: 1,
	nodes: [
		{ id: "a", title: "Alpha" },
		{ id: "b", title: "Beta", summary: "The second idea." },
		{ id: "c", title: "Gamma" },
	],
	edges: [
		{ from: "a", to: "b" },
		{ from: "b", to: "c" },
	],
} as PlanTree;
const teach = (id: string, at: number, step: string) =>
	({
		id,
		role: "assistant",
		stopReason: "toolUse",
		timestamp: at,
		content: [
			{ type: "text", text: `About ${step}` },
			{ type: "toolCall", id: `c-${id}`, name: "quiz", arguments: { nodeId: step } },
		],
	}) as unknown as LhMessage;
const lesson = (daysAgo: number) => {
	const at = Date.now() - daysAgo * DAY;
	return [teach("m1", at - 3000, "a"), teach("m2", at - 2000, "b"), teach("m3", at, "b")];
};

type Answer = { status: number; body: unknown } | "offline";
const posts: unknown[] = [];
const show = jest.fn();
/** The computer answers when this ends. */
let slow: Promise<void> = Promise.resolve();
const slowStart = () => {
	let end!: () => void;
	slow = new Promise((resolve) => (end = resolve));
	return () => act(async () => end());
};
/** Time for the whole start to end. */
const settled = () =>
	act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
/** The same screen with other messages. */
let lastView: ((messages: LhMessage[]) => ReactElement) | undefined;

async function open(
	messages: LhMessage[],
	{
		plan = tree,
		answer = { status: 200, body: { id: "chat_w" } },
		mode = "macRemote",
		isLesson = true,
	}: { plan?: PlanTree | null; answer?: Answer; mode?: ModeId; isLesson?: boolean } = {},
) {
	const fetchImpl = (async (_url: string, init?: RequestInit) => {
		posts.push(JSON.parse(String(init?.body)));
		await slow;
		if (answer === "offline") throw new TypeError("Network request failed");
		return new Response(JSON.stringify(answer.body), {
			status: answer.status,
			headers: { "content-type": "application/json" },
		});
	}) as unknown as typeof fetch;
	let saved: string | null = null;
	const store = createFlagStore({
		defaults: { macRemote: true, onPhone: true, cloudHost: false },
		storage: {
			read: async () => saved,
			write: async (value) => void (saved = value),
			clear: async () => void (saved = null),
		},
	});
	await store.load();
	await store.choose(mode);
	const view = (messages: LhMessage[]) => (
		<FlagsProvider store={store}>
			<MacFetchContext.Provider value={fetchImpl}>
				<WelcomeBackCard
					record={{ id: "chat_1", kind: isLesson ? undefined : "practice" }}
					tree={plan}
					chat={{ messages: projectView(messages), nativeMessages: messages, show }}
					onLayout={() => {}}
				/>
			</MacFetchContext.Provider>
		</FlagsProvider>
	);
	lastView = view;
	return render(view(messages));
}

beforeEach(() => {
	mockKeychain.clear();
	mockKeychainFails = false;
	posts.length = 0;
	slow = Promise.resolve();
	show.mockClear();
	mockPush.mockClear();
	mockWindow.fontScale = 1;
	mockWindow.height = 874;
});

it("shows the last step, its summary, the next step and the links after 3 days", async () => {
	await open(lesson(3));
	expect(await screen.findByText("You were last here 3 days ago.")).toBeTruthy();
	expect(screen.getByText("Your last step: Beta")).toBeTruthy();
	expect(screen.getByText("The second idea.")).toBeTruthy();
	expect(screen.getByText("Next: Gamma")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("welcome-back-step-link"));
	expect(show).toHaveBeenLastCalledWith({ kind: "first", messageId: "m2" });
	await fireEvent.press(screen.getByTestId("welcome-back-last-link"));
	expect(show).toHaveBeenLastCalledWith({ kind: "first", messageId: "m3" });
	expect(posts).toEqual([]);
});

/** The testIDs in the card, in the order on the screen. */
function idsInCard(): string[] {
	const ids: string[] = [];
	const walk = (node: ReturnType<typeof screen.getByTestId>) => {
		if (node.props.testID && ids.at(-1) !== node.props.testID) ids.push(node.props.testID);
		for (const child of node.children) if (typeof child !== "string") walk(child);
	};
	walk(screen.getByTestId("welcome-back"));
	return ids;
}

it("has a height limit with large text, and each action scrolls into view", async () => {
	mockWindow.fontScale = 2.14;
	await open(lesson(3));
	const card = await screen.findByTestId("welcome-back");
	expect(StyleSheet.flatten(card.props.style).maxHeight).toBe(262);
	const ids = idsInCard();
	// Close stays above the part that scrolls, and the actions are first in it.
	const scroll = ids.indexOf("welcome-back-scroll");
	expect(scroll).toBeGreaterThan(ids.indexOf("welcome-back-close"));
	expect(ids.indexOf("welcome-back-warm-up")).toBeGreaterThan(scroll);
	for (const action of ["warm-up", "step-link", "last-link"])
		expect(ids.indexOf(`welcome-back-${action}`)).toBeLessThan(ids.indexOf("welcome-back-current"));
	expect(screen.getByText("The second idea.")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("welcome-back-last-link"));
	expect(show).toHaveBeenLastCalledWith({ kind: "first", messageId: "m3" });
});

// At the largest text size (3.1), a title of two rows leaves room for only a
// part of one button.
it("keeps its title on one row with the largest text, so that the actions show", async () => {
	mockWindow.fontScale = 3.12;
	await open(lesson(3));
	const title = await screen.findByText("Welcome back");
	const { lineHeight } = StyleSheet.flatten(title.props.style);
	expect(title.props.maxFontSizeMultiplier * lineHeight).toBeLessThanOrEqual(48);
});

it("has no height limit with standard text", async () => {
	await open(lesson(3));
	const card = await screen.findByTestId("welcome-back");
	expect(StyleSheet.flatten(card.props.style).maxHeight).toBeUndefined();
	const ids = idsInCard();
	expect(ids.indexOf("welcome-back-current")).toBeLessThan(ids.indexOf("welcome-back-warm-up"));
});

// 1.353 is the largest standard text size of iOS, 1.786 the smallest
// accessibility size. 667 is the height of the iPhone SE.
it.each([
	[1.353, false],
	[1.786, true],
])("at a text scale of %p on a small phone, a height limit is %p", async (scale, limited) => {
	mockWindow.fontScale = scale;
	mockWindow.height = 667;
	await open(lesson(3));
	const card = await screen.findByTestId("welcome-back");
	const { maxHeight = Infinity } = StyleSheet.flatten(card.props.style);
	expect(maxHeight <= 667 / 3).toBe(limited);
});

it("with large text, shows a start error next to the actions, before the steps (error state)", async () => {
	mockWindow.fontScale = 3.12;
	await open(lesson(3), { answer: "offline" });
	await fireEvent.press(await screen.findByTestId("welcome-back-warm-up"));
	expect(await screen.findByTestId("welcome-back-error")).toHaveTextContent(/lost the connection/);
	const ids = idsInCard();
	const error = ids.indexOf("welcome-back-error");
	expect(error).toBeGreaterThan(ids.indexOf("welcome-back-scroll"));
	for (const text of ["days", "current", "next"])
		expect(ids.indexOf(`welcome-back-${text}`)).toBeGreaterThan(error);
});

it("does not show after 1 day or in a practice session", async () => {
	await open(lesson(1));
	await waitFor(() => expect(screen.queryByTestId("welcome-back")).toBeNull());
	await screen.unmount();
	await open(lesson(3), { isLesson: false });
	await waitFor(() => expect(screen.queryByTestId("welcome-back")).toBeNull());
});

it("stays closed when the lesson opens again, and shows after a newer gap", async () => {
	const old = lesson(9);
	await open(old);
	await fireEvent.press(await screen.findByTestId("welcome-back-close"));
	expect(screen.queryByTestId("welcome-back")).toBeNull();
	expect(mockKeychain.get("lh.welcomeBack.chat_1")).toBe(String(old[2]!.timestamp));
	await screen.unmount();
	await open([...old, ...lesson(3)]);
	expect(await screen.findByTestId("welcome-back")).toBeTruthy();
	await screen.unmount();
	await open(old);
	await waitFor(() => expect(screen.queryByTestId("welcome-back")).toBeNull());
});

it("shows and closes when the Keychain fails (error state)", async () => {
	mockKeychainFails = true;
	await open(lesson(3));
	await fireEvent.press(await screen.findByTestId("welcome-back-close"));
	expect(screen.queryByTestId("welcome-back")).toBeNull();
});

it("shows when the learner comes back to an app that stayed open", async () => {
	const listeners: ((s: AppStateStatus) => void)[] = [];
	// Not a spy: its restore would also drop React Native's own mock.
	const original = AppState.addEventListener;
	AppState.addEventListener = ((_type: string, fn: (s: AppStateStatus) => void) => {
		listeners.push(fn);
		return { remove: () => {} };
	}) as unknown as typeof original;
	const realNow = Date.now;
	try {
		await open(lesson(0));
		expect(screen.queryByTestId("welcome-back")).toBeNull();
		Date.now = () => realNow() + 3 * DAY;
		await act(async () => listeners.forEach((fn) => fn("active")));
		expect(await screen.findByTestId("welcome-back")).toBeTruthy();
	} finally {
		Date.now = realNow;
		await screen.unmount();
		AppState.addEventListener = original;
	}
});

type KeyboardEventName = "keyboardDidShow" | "keyboardDidHide";
async function withKeyboard(
	run: (send: (event: KeyboardEventName) => Promise<void>) => Promise<void>,
) {
	const heard = new Map<string, () => void>();
	const original = Keyboard.addListener;
	Keyboard.addListener = ((type: string, fn: () => void) => {
		heard.set(type, fn);
		return { remove: () => {} };
	}) as unknown as typeof original;
	try {
		await run((event) => act(async () => heard.get(event)!()));
	} finally {
		await screen.unmount();
		Keyboard.addListener = original;
	}
}

it("makes room for the keyboard and comes back after it", () =>
	withKeyboard(async (send) => {
		await open(lesson(3));
		await screen.findByTestId("welcome-back");
		await send("keyboardDidShow");
		expect(screen.queryByTestId("welcome-back")).toBeNull();
		await send("keyboardDidHide");
		expect(screen.getByTestId("welcome-back")).toBeTruthy();
	}));

it("opens the warm-up when the keyboard shows during a slow start", () =>
	withKeyboard(async (send) => {
		const answer = slowStart();
		await open(lesson(3));
		await fireEvent.press(await screen.findByTestId("welcome-back-warm-up"));
		await send("keyboardDidShow");
		await answer();
		await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
		expect(posts).toHaveLength(1);
	}));

it("keeps the start error for the time after the keyboard (error state)", () =>
	withKeyboard(async (send) => {
		const answer = slowStart();
		await open(lesson(3), { answer: "offline" });
		await fireEvent.press(await screen.findByTestId("welcome-back-warm-up"));
		await send("keyboardDidShow");
		await answer();
		await send("keyboardDidHide");
		expect(await screen.findByTestId("welcome-back-error")).toBeTruthy();
	}));

it("does not open the warm-up when the learner closed the card during a slow start", async () => {
	const answer = slowStart();
	await open(lesson(3));
	await fireEvent.press(await screen.findByTestId("welcome-back-warm-up"));
	await fireEvent.press(screen.getByTestId("welcome-back-close"));
	await answer();
	await settled();
	expect(posts).toHaveLength(1);
	expect(mockPush).not.toHaveBeenCalled();
});

it("does not show the error of an old card on the next one (error state)", async () => {
	const answer = slowStart();
	const { rerender } = await open(lesson(3), { answer: "offline" });
	await fireEvent.press(await screen.findByTestId("welcome-back-warm-up"));
	await fireEvent.press(screen.getByTestId("welcome-back-close"));
	await answer();
	await settled();
	// A newer message with its own gap brings the next card.
	await rerender(lastView!(lesson(2)));
	expect(await screen.findByTestId("welcome-back")).toBeTruthy();
	expect(screen.queryByTestId("welcome-back-error")).toBeNull();
});

it("shows only the last message link in a lesson with no plan (error state)", async () => {
	await open(lesson(3), { plan: null });
	expect(await screen.findByTestId("welcome-back-last-link")).toBeTruthy();
	for (const id of ["current", "next", "step-link", "warm-up"])
		expect(screen.queryByTestId(`welcome-back-${id}`)).toBeNull();
});

it("Warm me up starts a practice of the last steps with at most 3 problems", async () => {
	await open(lesson(3));
	await fireEvent.press(await screen.findByTestId("welcome-back-warm-up"));
	await waitFor(() =>
		expect(mockPush).toHaveBeenCalledWith({ pathname: "/session/[id]", params: { id: "chat_w" } }),
	);
	expect(posts).toEqual([
		{
			title:
				'Practice these steps of the lesson with me: "Alpha", "Beta". Give me at most 3 problems.',
			kind: "practice",
			practiceSource: { lessonChatId: "chat_1", stepIds: ["a", "b"], maxProblems: 3 },
		},
	]);
});

it.each<[string, Answer, string]>([
	[
		"the phone cannot reach the computer",
		"offline",
		"The phone lost the connection to the computer. Check that the computer is on and that OrbiTutor is open, and then try again.",
	],
	[
		"the computer has no model access",
		{ status: 503, body: { error: "x", code: "models_not_configured", missing: ["strong"] } },
		"Your computer has no Strong model set. In OrbiTutor on the computer, open Settings, select a model, and then try again.",
	],
	[
		"a step left the plan",
		{
			status: 409,
			body: { error: "A step is no longer in the lesson plan. Open the plan again." },
		},
		"A step is no longer in the lesson plan. Close the plan, and then open it again.",
	],
])("shows its message and opens nothing when %s (error state)", async (_name, answer, message) => {
	await open(lesson(3), { answer });
	await fireEvent.press(await screen.findByTestId("welcome-back-warm-up"));
	expect(await screen.findByTestId("welcome-back-error")).toHaveTextContent(message);
	expect(mockPush).not.toHaveBeenCalled();
});

it("Warm me up starts a practice for a lesson that runs on this phone", async () => {
	await open(lesson(3), { mode: "onPhone" });
	await fireEvent.press(await screen.findByTestId("welcome-back-warm-up"));
	await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
	expect(posts).toEqual([
		expect.objectContaining({
			practiceSource: { lessonChatId: "chat_1", stepIds: ["a", "b"], maxProblems: 3 },
		}),
	]);
});

it("makes one practice for a second tap while the practice screen slides in", async () => {
	await open(lesson(3));
	await fireEvent.press(await screen.findByTestId("welcome-back-warm-up"));
	await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
	await fireEvent.press(screen.getByTestId("welcome-back-warm-up"));
	await settled();
	expect(posts).toHaveLength(1);
});
