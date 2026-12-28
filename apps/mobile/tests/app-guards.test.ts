/** The native guards of the app (modules/app-guards): the JS side and the list of hosts. */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { pagesLimited } from "@/lib/app-guards";
import { ARTIFACT_CDN_HOSTS } from "@/lib/artifacts";

const mockGuards = { value: null as { pagesLimited: boolean } | null };
jest.mock("expo-modules-core", () => ({
	...jest.requireActual("expo-modules-core"),
	requireOptionalNativeModule: (name: string) => (name === "AppGuards" ? mockGuards.value : null),
}));
const native = (file: string) =>
	readFileSync(join(__dirname, "../modules/app-guards", file), "utf8");

it("is false with no native guard, and when the system cannot limit a page", () => {
	expect(pagesLimited()).toBe(false);
	mockGuards.value = { pagesLimited: false };
	expect(pagesLimited()).toBe(false);
	mockGuards.value = { pagesLimited: true };
	expect(pagesLimited()).toBe(true);
});

it("the native guard allows the same hosts as the page rules", () => {
	const [, list] = /static let hosts = \[([^\]]*)\]/.exec(native("ios/PageNetwork.swift"))!;
	expect(JSON.parse(`[${list}]`)).toEqual([...ARTIFACT_CDN_HOSTS]);
});

it("the guards start with the app, before a page or a request", () => {
	const config = JSON.parse(native("expo-module.config.json"));
	expect(config.apple.appDelegateSubscribers).toEqual(["AppGuardsSubscriber"]);
	const start = native("ios/AppGuardsModule.swift").split("willFinishLaunchingWithOptions")[1]!;
	for (const guard of [
		"NetworkCache.turnOff()",
		"setCustomURLSessionConfigurationProvider { NetworkCache.configuration() }",
		"AppGuards.limitPages()",
	])
		expect(start).toContain(guard);
});
