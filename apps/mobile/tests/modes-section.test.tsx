/**
 * Issue 24 part A: the "Where lessons run" section of Settings. Mac remote is
 * in use; the modes that are not built show "Coming soon" and have no action.
 */
import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { ModesSection } from "@/components/modes-section";
import { MODES } from "@/lib/feature-flags";

const flat = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style);

describe("ModesSection", () => {
	beforeEach(() => render(<ModesSection inUse="macRemote" />));

	it("shows one card for each mode, in the MODES order", () => {
		expect(screen.getByText("Where lessons run")).toBeTruthy();
		for (const mode of MODES) expect(screen.getByTestId(`mode-${mode.id}`)).toBeTruthy();
		expect(screen.getByText(/Sign in with ChatGPT/)).toBeTruthy();
	});

	it("marks the mode in use and labels the others coming soon", () => {
		expect(screen.getByLabelText("On computer, in use")).toBeTruthy();
		expect(screen.getByLabelText("On phone, coming soon, not available")).toBeTruthy();
		expect(screen.getByLabelText("Cloud host, coming soon, not available")).toBeTruthy();
		expect(screen.getAllByText("Coming soon")).toHaveLength(2);
	});

	it("draws the mode in use as a solid card and the others as dashed cards", () => {
		expect(flat("mode-macRemote").borderStyle).toBeUndefined();
		expect(flat("mode-onPhone").borderStyle).toBe("dashed");
		expect(flat("mode-cloudHost").borderStyle).toBe("dashed");
	});

	it("gives the coming soon cards no action", () => {
		for (const id of ["mode-onPhone", "mode-cloudHost"]) {
			const card = screen.getByTestId(id);
			expect(card.props.onPress).toBeUndefined();
			expect(card.props.accessibilityRole).toBeUndefined();
		}
	});
});
