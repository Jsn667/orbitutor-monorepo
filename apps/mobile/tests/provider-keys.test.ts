/** The learner's API keys stay in the Keychain, and the screens see a masked form. */
import * as SecureStore from "expo-secure-store";

import { providerKeys } from "@/lib/provider-keys";

const mockItems = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
	WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
	getItemAsync: async (k: string) => mockItems.get(k) ?? null,
	setItemAsync: jest.fn(async (k: string, v: string) => void mockItems.set(k, v)),
}));

it("keeps two keys that are saved at the same time, and masks them", async () => {
	await Promise.all([
		providerKeys.set("OPENAI_API_KEY", "sk-1234567890"),
		providerKeys.set("XAI_API_KEY", "short"),
	]);
	expect((await providerKeys.all()).OPENAI_API_KEY).toBe("sk-1234567890");
	expect(await providerKeys.masked()).toEqual({
		OPENAI_API_KEY: "…7890 · 13 chars",
		XAI_API_KEY: "… · 5 chars",
	});
	await providerKeys.remove("XAI_API_KEY");
	expect(Object.keys(await providerKeys.all())).toEqual(["OPENAI_API_KEY"]);
});

it("a save that fails says so, and the next one works", async () => {
	jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error("locked"));
	await expect(providerKeys.set("A", "1")).rejects.toThrow("locked");
	await providerKeys.set("B", "2");
	expect((await providerKeys.all()).B).toBe("2");
});
