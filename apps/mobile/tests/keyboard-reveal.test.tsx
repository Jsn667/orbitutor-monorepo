/** The button under a field stays above the keyboard (Settings, Providers). */
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Keyboard, ScrollView, Text, TextInput } from "react-native";

import { AboveKeyboard, RevealScroll } from "@/components/keyboard-reveal";
import { KeyRow } from "@/components/providers";
import { SPACE } from "@/components/spacing";
import { Screen } from "@/components/ui";

// Jest has no layout: these are the functions of React Native's own mocks.
const measure = (
	jest.requireActual("@react-native/jest-preset/jest/MockNativeMethods") as {
		default: { measureInWindow: jest.Mock };
	}
).default.measureInWindow;
const scrollTo = (ScrollView.prototype as unknown as { scrollTo: jest.Mock }).scrollTo;

const KEYBOARD = { screenX: 0, screenY: 500, width: 390, height: 340 };
let shown: () => void = () => {};
beforeEach(() => {
	scrollTo.mockClear();
	jest.spyOn(Keyboard, "addListener").mockImplementation(((event: string, f: () => void) => {
		if (event === "keyboardDidShow") shown = f;
		return { remove: () => {} };
	}) as never);
	jest.spyOn(Keyboard, "metrics").mockReturnValue(KEYBOARD as never);
});
afterEach(() => {
	measure.mockReset();
	jest.restoreAllMocks();
});
/** The group is at `y` in the window, with a height of 120. */
const groupAt = (y: number) =>
	measure.mockImplementation((done: (...n: number[]) => void) => done(0, y, 358, 120));

async function open() {
	await render(
		<RevealScroll testID="scroll">
			<AboveKeyboard gap={8}>
				<TextInput testID="field" />
				<Text>Save key</Text>
			</AboveKeyboard>
		</RevealScroll>,
	);
}

it("scrolls only as far as the keyboard covers the group", async () => {
	groupAt(450);
	await open();
	await act(async () => shown());
	expect(scrollTo).not.toHaveBeenCalled(); // the cursor is in another field
	await fireEvent.scroll(screen.getByTestId("scroll"), {
		nativeEvent: { contentOffset: { x: 0, y: 200 } },
	});
	await fireEvent(screen.getByTestId("field"), "focus");
	await act(async () => shown());
	expect(scrollTo).toHaveBeenLastCalledWith({
		y: 200 + 450 + 120 + SPACE.md - KEYBOARD.screenY,
		animated: true,
	});
	scrollTo.mockClear();
	await fireEvent(screen.getByTestId("field"), "blur");
	await act(async () => shown());
	expect(scrollTo).not.toHaveBeenCalled();
});

it("does not scroll when the keyboard covers nothing", async () => {
	groupAt(100);
	await open();
	await fireEvent(screen.getByTestId("field"), "focus");
	expect(scrollTo).not.toHaveBeenCalled();
});

it("keeps Save key of Settings above the keyboard", async () => {
	groupAt(450);
	await render(
		<Screen>
			<KeyRow name="BRAVE_API_KEY" label="Brave" masked={undefined} startOpen onSaved={() => {}} />
		</Screen>,
	);
	await fireEvent(screen.getByTestId("key-BRAVE_API_KEY-field"), "focus");
	expect(scrollTo).toHaveBeenCalled();
});
