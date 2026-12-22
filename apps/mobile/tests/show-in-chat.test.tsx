/**
 * Slice L4 on the phone: the jump of "Show in chat" apart from the session
 * screen (src/components/show-in-chat.tsx): the row that it opens, the
 * highlight, the notice and their end.
 */
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useEffect } from "react";
import { Text } from "react-native";

import { useShowInChat, type StepChat } from "@/components/show-in-chat";
import { STEP_NEAREST_MESSAGE, STEP_SCROLL_FAILED, type LhViewMessage } from "@/lib/shared";
import { transcriptRows } from "@/lib/transcript";

const messages = [
	{ id: "u1", role: "user", parts: [{ type: "text", id: "u1-t0", text: "Hello" }] },
	{ id: "m1", role: "assistant", parts: [{ type: "text", id: "m1-t0", text: "One." }] },
	{ id: "m2", role: "assistant", parts: [{ type: "text", id: "m2-t0", text: "Two." }] },
] as LhViewMessage[];
const rows = transcriptRows(messages);

let opened: number[];
let show: StepChat["show"];
function Screen({ onChat }: { onChat: (chat: StepChat) => void }) {
	const inChat = useShowInChat(messages, [], rows, (row) => void opened.push(row));
	useEffect(() => {
		onChat(inChat.chat);
	});
	return (
		<>
			<Text testID="spotlight">{String(inChat.spotlight)}</Text>
			{inChat.notice}
		</>
	);
}
const spotlight = () => screen.getByTestId("spotlight").props.children;

beforeEach(async () => {
	opened = [];
	jest.useFakeTimers();
	await render(<Screen onChat={(chat) => void (show = chat.show)} />);
});
afterEach(() => jest.useRealTimers());

it("opens the row of the message and highlights it for a short time, with no notice", async () => {
	expect(spotlight()).toBe("null");
	await act(async () => show({ kind: "first", messageId: "m2" }));
	expect(opened).toEqual([2]);
	expect(spotlight()).toBe("2");
	expect(screen.queryByTestId("show-in-chat-notice")).toBeNull();
	await act(async () => jest.advanceTimersByTime(60_000));
	expect(spotlight()).toBe("null");
});

it("gives the second jump its full highlight time", async () => {
	await act(async () => show({ kind: "first", messageId: "m1" }));
	await act(async () => jest.advanceTimersByTime(2_000));
	await act(async () => show({ kind: "first", messageId: "m1" }));
	await act(async () => jest.advanceTimersByTime(2_000));
	expect(spotlight()).toBe("1");
});

it("removes the nearest message notice after a time, and at the next good jump", async () => {
	await act(async () => show({ kind: "nearest", messageId: "m1" }));
	expect(screen.getByText(STEP_NEAREST_MESSAGE)).toBeTruthy();
	await act(async () => show({ kind: "first", messageId: "m2" }));
	expect(screen.queryByTestId("show-in-chat-notice")).toBeNull();
	await act(async () => show({ kind: "nearest", messageId: "m1" }));
	expect(screen.getByText(STEP_NEAREST_MESSAGE)).toBeTruthy();
	await act(async () => jest.advanceTimersByTime(60_000));
	expect(screen.queryByTestId("show-in-chat-notice")).toBeNull();
});

it("says that it could not go to the step, and moves nothing (error state: no row)", async () => {
	await act(async () => show({ kind: "first", messageId: "gone" }));
	expect(opened).toEqual([]);
	expect(spotlight()).toBe("null");
	expect(screen.getByText(STEP_SCROLL_FAILED)).toBeTruthy();
	await fireEvent.press(screen.getByTestId("show-in-chat-notice-close"));
	expect(screen.queryByTestId("show-in-chat-notice")).toBeNull();
});
