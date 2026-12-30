/** The delete sheet (components/delete-session-sheet.tsx): its buttons at each text size. */
import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { DeleteSessionSheet } from "@/components/delete-session-sheet";

const mockWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
	__esModule: true,
	default: () => mockWindow,
}));
jest.mock("@/lib/connection-context", () => ({
	...jest.requireActual("@/lib/connection-context"),
	useMacFetch: () => fetch,
}));

// 1.35 is the largest standard size of iOS, 1.79 and 3.12 the first and last accessibility sizes.
it.each([
	[1, "row"],
	[1.35, "row"],
	[1.79, "column"],
	[3.12, "column"],
])("at the text scale %s, the buttons are in a %s", async (scale, direction) => {
	mockWindow.fontScale = scale;
	await render(<DeleteSessionSheet session={{ id: "a", title: "Tides" }} onClose={() => {}} />);
	const row = screen.getByTestId("delete-session-buttons");
	expect(StyleSheet.flatten(row.props.style).flexDirection).toBe(direction);
});
