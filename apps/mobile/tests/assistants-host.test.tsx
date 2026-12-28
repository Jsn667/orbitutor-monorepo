/** The assistants follow the state of the app (issue 12 F1): iOS stops the app in the background. */
import { act, render } from "@testing-library/react-native";
import { AppState } from "react-native";

import { AssistantsHost } from "@/components/assistants-host";
import { hiddenPages } from "@/lib/hidden-pages";

const mockCalls: string[] = [];
const mockLessons = {
	value: {
		assistants: {
			resume: () => void mockCalls.push("resume"),
			pause: () => void mockCalls.push("pause"),
		},
	} as object | null,
};
jest.mock("@/solo", () => ({ phoneLessons: () => mockLessons.value }));

it("starts the open work with the app, stops in the background, and goes on after the return", async () => {
	let change: (state: string) => void = () => {};
	const remove = jest.fn();
	jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, f: typeof change) => {
		change = f;
		return { remove };
	}) as never);
	jest.spyOn(hiddenPages, "pause").mockImplementation(() => void mockCalls.push("page pause"));
	jest.spyOn(hiddenPages, "resume").mockImplementation(() => void mockCalls.push("page resume"));
	await render(<AssistantsHost />);
	expect(mockCalls).toEqual(["resume"]);
	await act(async () => ["inactive", "background", "inactive", "active"].forEach((s) => change(s)));
	expect(mockCalls).toEqual(["resume", "page pause", "pause", "page resume", "resume"]);
	const { screen } = jest.requireActual("@testing-library/react-native");
	await screen.unmount();
	expect(mockCalls.at(-1)).toBe("pause");
	expect(remove).toHaveBeenCalled();
});

it("does nothing when the store of the phone does not open", async () => {
	mockLessons.value = null;
	mockCalls.length = 0;
	await render(<AssistantsHost />);
	expect(mockCalls).toEqual([]);
});
