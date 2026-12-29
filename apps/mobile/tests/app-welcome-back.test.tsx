/**
 * Slice L5 in the real session screen of the phone: the welcome back card
 * over the transcript, its links, "Warm me up" and the send that ends the gap
 * (src/app/session/[id].tsx, docs/practice/PLAN.md 4.8).
 */
import { act } from "@testing-library/react-native";
import { router } from "expo-router";
import { ScrollView } from "react-native";
import { fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";
import path from "node:path";

import { clearLastKnownSteps } from "@/lib/practice-steps";
import { STEP_NEAREST_MESSAGE } from "@/lib/shared";
import { FakeMac, pairedConnection, type Rec } from "./helpers/fake-mac";
import { inTab } from "./helpers/tabs";

const mockKeychain = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
	AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
	WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
	getItemAsync: async (key: string) => mockKeychain.get(key) ?? null,
	setItemAsync: async (key: string, value: string) => void mockKeychain.set(key, value),
	deleteItemAsync: async (key: string) => void mockKeychain.delete(key),
}));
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
jest.setTimeout(30_000);

const DAY = 86_400_000;
const TREE = {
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
};
const TOTAL = 80;
const line = (i: number) => `Message number ${i} of the long lesson.`;
const quiz = (id: string, nodeId: string) => ({
	type: "toolCall",
	id,
	name: "quiz",
	arguments: { question: "Q?", nodeId },
});

let mac: FakeMac;
const posts: Rec[] = [];
beforeEach(() => {
	mockKeychain.clear();
	mockKeychain.set("lh.connection.v1", pairedConnection());
	clearLastKnownSteps();
	posts.length = 0;
	mac = new FakeMac();
	const handle = mac.handle;
	globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		if (init?.method === "POST" && String(url).endsWith("/api/chats"))
			posts.push(JSON.parse(String(init.body)) as Rec);
		return handle(url, init as RequestInit);
	}) as unknown as typeof fetch;
});

/** A lesson with its last message `daysAgo` days ago. Step a starts at
 *  message 2 and step b at message 5. `beta` is the content of message 5. */
async function openLesson(
	daysAgo: number,
	{ kind, beta }: { kind?: "practice"; beta?: Rec[] } = {},
) {
	const at = Date.now() - daysAgo * DAY;
	const messages: Rec[] = [
		mac.assistant([{ type: "toolCall", id: "p1", name: "plan_init", arguments: {} }]),
		{
			id: "r_p1",
			role: "toolResult",
			toolCallId: "p1",
			toolName: "plan_init",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true, tree: TREE },
			isError: false,
			timestamp: at,
		},
	];
	for (let i = 0; i < TOTAL; i++) {
		const said = { type: "text", text: line(i) };
		const content =
			i === 2 ? [said, quiz("q_a", "a")] : i === 5 ? (beta ?? [said, quiz("q_b", "b")]) : [said];
		messages.push(mac.assistant(content));
	}
	for (const message of messages) message.timestamp = at;
	const id = mac.add("A long lesson", messages, kind);
	await renderRouter(APP, { initialUrl: "/" });
	await inTab("teach");
	await act(async () => router.push({ pathname: "/session/[id]", params: { id } }));
	expect(await screen.findByText(line(TOTAL - 1))).toBeTruthy();
	return id;
}

it("shows over the transcript of a lesson that opens at its end, and makes no session", async () => {
	await openLesson(3);
	const card = await screen.findByTestId("welcome-back");
	expect(within(card).getByText("You were last here 3 days ago.")).toBeTruthy();
	expect(within(card).getByText("Your last step: Beta")).toBeTruthy();
	expect(within(card).getByText("Next: Gamma")).toBeTruthy();
	expect(within(screen.getByTestId("transcript-scroll")).queryByTestId("welcome-back")).toBeNull();
	expect(posts).toEqual([]);
	expect(mac.inputs).toEqual([]);
});

it("does not show after 1 day", async () => {
	await openLesson(1);
	await act(async () => {});
	expect(screen.queryByTestId("welcome-back")).toBeNull();
});

it("does not show in a practice session", async () => {
	await openLesson(3, { kind: "practice" });
	await act(async () => {});
	expect(screen.queryByTestId("welcome-back")).toBeNull();
});

it("goes to the start of the step, which was not drawn, and back to the last message", async () => {
	await openLesson(3);
	expect(screen.queryByText(line(5))).toBeNull();
	await fireEvent.press(await screen.findByTestId("welcome-back-step-link"));
	expect(await screen.findByText(line(5))).toBeTruthy();
	expect(screen.queryByText(line(4))).toBeNull();
	expect(screen.queryByText(line(TOTAL - 1))).toBeNull();
	expect(screen.queryByTestId("show-in-chat-notice")).toBeNull();
	// The card stays, so the learner can use the other link.
	await fireEvent.press(screen.getByTestId("welcome-back-last-link"));
	expect(await screen.findByText(line(TOTAL - 1))).toBeTruthy();
	expect(screen.queryByText(line(5))).toBeNull();
});

it("says when the step link shows the nearest message", async () => {
	await openLesson(3, { beta: [quiz("q_b", "b")] });
	await fireEvent.press(await screen.findByTestId("welcome-back-step-link"));
	expect(await screen.findByText(line(6))).toBeTruthy();
	expect(await screen.findByText(STEP_NEAREST_MESSAGE)).toBeTruthy();
});

it("goes when the learner sends a message", async () => {
	await openLesson(3);
	await screen.findByTestId("welcome-back");
	await act(async () => fireEvent.changeText(screen.getByTestId("composer"), "I am back"));
	await fireEvent.press(screen.getByTestId("send"));
	expect(await screen.findByText("I am back")).toBeTruthy();
	await waitFor(() => expect(screen.queryByTestId("welcome-back")).toBeNull());
});

it("Warm me up opens the new practice and sends its first message there", async () => {
	const lessonId = await openLesson(3);
	await fireEvent.press(await screen.findByTestId("welcome-back-warm-up"));
	const prompt =
		'Practice these steps of the lesson with me: "Alpha", "Beta". Give me at most 3 problems.';
	await waitFor(() => expect(mac.inputs).toHaveLength(1));
	expect(mac.inputs[0]).toMatchObject({ type: "text", text: prompt });
	expect(posts).toEqual([
		{
			title: prompt,
			kind: "practice",
			practiceSource: { lessonChatId: lessonId, stepIds: ["a", "b"], maxProblems: 3 },
		},
	]);
	const practice = [...mac.chats.values()].find((chat) => chat.kind === "practice");
	expect(practice?.messages.some((message) => message.content === prompt)).toBe(true);
});

it("keeps the end in view when the card takes space, not after a step link", async () => {
	const { scrollToEnd } = ScrollView.prototype as unknown as { scrollToEnd: jest.Mock };
	await openLesson(3);
	const card = await screen.findByTestId("welcome-back");
	const layout = { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 200 } } };
	scrollToEnd.mockClear();
	await fireEvent(card, "layout", layout);
	expect(scrollToEnd.mock.calls).toEqual([[{ animated: false }]]);
	await fireEvent.press(screen.getByTestId("welcome-back-step-link"));
	scrollToEnd.mockClear();
	await fireEvent(card, "layout", layout);
	expect(scrollToEnd).not.toHaveBeenCalled();
});
