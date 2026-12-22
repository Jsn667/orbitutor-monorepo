/**
 * Slice L4 on the phone: "Show in chat" on the step card closes the Plan
 * sheet and draws the transcript from the step's first message
 * (src/components/show-in-chat.tsx, docs/practice/PLAN.md 4.7).
 */
import { router } from "expo-router";
import { fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import path from "node:path";

import { act } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { clearLastKnownSteps } from "@/lib/practice-steps";
import { STEP_LESSON_DELETED, STEP_NEAREST_MESSAGE, STEP_NOT_IN_CHAT } from "@/lib/shared";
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

const TREE = {
	version: 1,
	nodes: [
		{ id: "a", title: "Alpha" },
		{ id: "b", title: "Beta" },
		{ id: "c", title: "Gamma" },
	],
	edges: [],
};
const line = (i: number) => `Message number ${i} of the long lesson.`;
const quiz = (id: string, nodeId: string) => ({
	type: "toolCall",
	id,
	name: "quiz",
	arguments: { question: "Q?", nodeId },
});

let mac: FakeMac;
let deleted: boolean;
let offline: boolean;
beforeEach(() => {
	mockKeychain.clear();
	mockKeychain.set("lh.connection.v1", pairedConnection());
	clearLastKnownSteps();
	mac = new FakeMac();
	deleted = false;
	offline = false;
	const handle = mac.handle;
	globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		if (offline) throw new TypeError("Network request failed");
		return deleted && String(url).includes("/api/practice/steps")
			? new Response(JSON.stringify({ error: "The lesson does not exist." }), { status: 404 })
			: handle(url, init as RequestInit);
	}) as unknown as typeof fetch;
});

/** Step a starts at message 5, step b at message 60 of 80. `alpha` is the content of message 5. */
async function openLesson(alpha: Rec[] = [{ type: "text", text: line(5) }, quiz("q_a", "a")]) {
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
			timestamp: 1,
		},
	];
	for (let i = 0; i < 80; i++) {
		const content =
			i === 5
				? alpha
				: i === 60
					? [{ type: "text", text: line(i) }, quiz("q_b", "b")]
					: [{ type: "text", text: line(i) }];
		messages.push(mac.assistant(content));
	}
	const id = mac.add("A long lesson", messages);
	await renderRouter(APP, { initialUrl: "/" });
	await inTab("teach");
	await act(async () => router.push({ pathname: "/session/[id]", params: { id } }));
	expect(await screen.findByText(line(79))).toBeTruthy();
	expect(screen.queryByText(line(6))).toBeNull();
}

async function openCard(stepId: string) {
	await fireEvent.press(await screen.findByTestId("open-plan"));
	await fireEvent.press(await screen.findByTestId(`plan-step-${stepId}`));
	await screen.findByTestId("step-card");
}

it("closes the sheet and draws the transcript from the step's first message, which was not drawn", async () => {
	await openLesson();
	await openCard("a");
	await fireEvent.press(await screen.findByTestId("step-card-show-in-chat"));
	expect(await screen.findByText(line(5))).toBeTruthy();
	expect(screen.queryByText(line(4))).toBeNull();
	expect(screen.queryByText(line(79))).toBeNull();
	expect(screen.getByTestId("later-rows")).toBeTruthy();
	expect(screen.getByTestId("go-latest")).toBeTruthy();
	await waitFor(() => expect(screen.queryByTestId("plan-sheet")).toBeNull());
	expect(screen.queryByTestId("show-in-chat-notice")).toBeNull();
});

it("keeps the text in the composer", async () => {
	await openLesson();
	await act(async () => fireEvent.changeText(screen.getByTestId("composer"), "My half answer"));
	await openCard("a");
	await fireEvent.press(await screen.findByTestId("step-card-show-in-chat"));
	expect(await screen.findByText(line(5))).toBeTruthy();
	expect(screen.getByTestId("composer").props.value).toBe("My half answer");
});

it("goes back to the end with Latest", async () => {
	await openLesson();
	await openCard("a");
	await fireEvent.press(await screen.findByTestId("step-card-show-in-chat"));
	await fireEvent.press(await screen.findByTestId("go-latest"));
	expect(await screen.findByText(line(79))).toBeTruthy();
	expect(screen.queryByText(line(5))).toBeNull();
});

it("shows the nearest message and says so (error state: the first message does not show)", async () => {
	await openLesson([quiz("q_a", "a")]);
	await openCard("a");
	await fireEvent.press(await screen.findByTestId("step-card-show-in-chat"));
	expect(await screen.findByText(line(6))).toBeTruthy();
	expect(await screen.findByText(STEP_NEAREST_MESSAGE)).toBeTruthy();
	await fireEvent.press(screen.getByTestId("show-in-chat-notice-close"));
	expect(screen.queryByTestId("show-in-chat-notice")).toBeNull();
});

it("says that the step is not in the chat yet, with no button (error state: no teach call)", async () => {
	await openLesson();
	await openCard("c");
	expect(await screen.findByText(STEP_NOT_IN_CHAT)).toBeTruthy();
	expect(screen.queryByTestId("step-card-show-in-chat")).toBeNull();
});

it("says that the lesson was deleted (error state)", async () => {
	await openLesson();
	deleted = true;
	await openCard("a");
	expect(await screen.findByText(STEP_LESSON_DELETED)).toBeTruthy();
	expect(screen.queryByTestId("step-card-show-in-chat")).toBeNull();
});

/** The background colors of the views around a line of the transcript. */
function backgrounds(text: string): unknown[] {
	const colors: unknown[] = [];
	for (let node = screen.getByText(text).parent; node; node = node.parent)
		colors.push(StyleSheet.flatten(node.props.style)?.backgroundColor);
	return colors.filter((color) => color !== undefined);
}

it("highlights the step's first message, and not the next one", async () => {
	await openLesson();
	await openCard("a");
	await fireEvent.press(await screen.findByTestId("step-card-show-in-chat"));
	const around = backgrounds(line(6));
	expect(backgrounds(line(5)).filter((color) => !around.includes(color))).toHaveLength(1);
});

it("starts at the step's message when it is already in the last page", async () => {
	await openLesson();
	expect(screen.getByText(line(59))).toBeTruthy();
	await openCard("b");
	await fireEvent.press(await screen.findByTestId("step-card-show-in-chat"));
	await waitFor(() => expect(screen.queryByText(line(59))).toBeNull());
	expect(screen.getByText(line(60))).toBeTruthy();
	expect(screen.getByText(line(79))).toBeTruthy();
	expect(screen.queryByTestId("later-rows")).toBeNull();
});

it("goes to the step while the computer cannot be reached (error state: no connection)", async () => {
	await openLesson();
	offline = true;
	await openCard("a");
	await fireEvent.press(await screen.findByTestId("step-card-show-in-chat"));
	expect(await screen.findByText(line(5))).toBeTruthy();
	expect(screen.queryByText(line(79))).toBeNull();
});
