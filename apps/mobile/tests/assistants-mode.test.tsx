/** The assistants of the phone work only while lessons run on the phone (issue 12 F1). */
import { renderRouter, screen, waitFor } from "expo-router/testing-library";
import path from "node:path";

const mockFlags = { onPhone: true };
jest.mock("expo-secure-store", () => ({
	AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
	WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
	getItemAsync: async (key: string) =>
		key === "lh.flags.v1"
			? JSON.stringify({
					v: 1,
					overrides: { macRemote: !mockFlags.onPhone, onPhone: mockFlags.onPhone },
					developer: true,
				})
			: null,
	setItemAsync: async () => {},
	deleteItemAsync: async () => {},
}));
jest.mock("expo-device", () => ({ deviceName: "Test iPhone" }));
jest.mock("expo-camera", () => ({
	CameraView: () => null,
	useCameraPermissions: () => [{ granted: false }, async () => ({ granted: false })],
}));
jest.mock("@/lib/native-pinned-fetch", () => ({
	nativePinnedFetch: () => () => Promise.reject(new Error("no computer")),
}));
jest.mock("@/components/assistants-host", () => {
	const { View } = jest.requireActual("react-native");
	return { AssistantsHost: () => <View testID="assistants-host" /> };
});

it.each([
	["on the phone", true, 1],
	["on the computer", false, 0],
])("lessons run %s", async (_, onPhone, count) => {
	mockFlags.onPhone = onPhone;
	await renderRouter(path.resolve(__dirname, "../src/app"), { initialUrl: "/" });
	if (onPhone) await screen.findAllByText("On this phone");
	else await waitFor(() => expect(screen).toHavePathname("/onboarding"));
	expect(screen.queryAllByTestId("assistants-host")).toHaveLength(count);
});
