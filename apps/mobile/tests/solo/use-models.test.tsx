/** The model screens say why the store of this phone does not open. */
import { renderHook, waitFor } from "@testing-library/react-native";

import { useModels } from "@/lib/use-phone-settings";
import { NewerSchemaError } from "@/store/schema";

const mockReason: { error: unknown } = { error: null };
jest.mock("@/store/local-store", () => ({
	...jest.requireActual("@/store/local-store"),
	openPhoneStore: (log: (reason: unknown) => void) => {
		log(mockReason.error);
		return null;
	},
}));
jest.mock("@/lib/chatgpt-native", () => ({ chatGPTPhone: () => null }));

// The first load of the lesson engine with an empty cache needs some seconds.
jest.setTimeout(30_000);
beforeEach(() => void jest.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

it.each([
	["a full phone", new Error("database or disk is full"), /has no space for the lessons/],
	["a store of a newer app", new NewerSchemaError(9), /Update OrbiTutor on this phone/],
	["another fault", new Error("no such module: secret path"), /Close the app and open it again/],
])("tells the learner about %s", async (_name, error, text) => {
	mockReason.error = error;
	const { result } = await renderHook(() => useModels());
	await waitFor(() => expect(result.current.error).toMatch(text));
	expect(result.current.models).toEqual([]);
});
