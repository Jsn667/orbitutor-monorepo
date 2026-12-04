/** The cards of "Where lessons run" (issue 24 A, issue 12 C). */
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { ModeCards } from "@/components/modes-section";
import { BASE_DEFAULTS, MODES } from "@/lib/feature-flags";

const flat = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style);
const onChoose = jest.fn();
beforeEach(() => onChoose.mockClear());

it("a release build offers only the computer", async () => {
	await render(<ModeCards inUse="macRemote" flags={BASE_DEFAULTS} onChoose={onChoose} />);
	for (const mode of MODES) expect(screen.getByTestId(`mode-${mode.id}`)).toBeTruthy();
	expect(screen.getByLabelText("On your computer, in use")).toBeTruthy();
	expect(screen.getByLabelText("On this phone, coming soon, not available")).toBeTruthy();
	expect(screen.getAllByText("Coming soon")).toHaveLength(2);
	expect(flat("mode-macRemote").borderStyle).toBeUndefined();
	expect(flat("mode-onPhone").borderStyle).toBe("dashed");
	await fireEvent.press(screen.getByTestId("mode-onPhone"));
	await fireEvent.press(screen.getByTestId("mode-cloudHost"));
	expect(onChoose).not.toHaveBeenCalled();
});

it("with lessons on this phone, the learner can choose them", async () => {
	const flags = { ...BASE_DEFAULTS, onPhone: true };
	await render(<ModeCards inUse="macRemote" flags={flags} onChoose={onChoose} />);
	await fireEvent.press(screen.getByTestId("mode-onPhone"));
	expect(onChoose).toHaveBeenCalledWith("onPhone");
	expect(screen.getAllByText("Coming soon")).toHaveLength(1);
});
