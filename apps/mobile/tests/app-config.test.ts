/**
 * The iOS build number in app.config.ts. App Store Connect refuses an
 * upload with a build number that it already has, so the number must grow
 * with each build of master, and a bad override must stop the build with
 * a clear message (docs/RELEASES.md).
 */
import fs from "node:fs";
import path from "node:path";

import app from "../app.json";
import { buildNumber } from "../app.config";

describe("buildNumber", () => {
	it("uses the commit count of the branch", () => {
		expect(buildNumber({})).toMatch(/^[1-9]\d*$/);
	});

	it("uses IOS_BUILD_NUMBER when it is set", () => {
		expect(buildNumber({ IOS_BUILD_NUMBER: " 42 " })).toBe("42");
	});

	it("refuses an IOS_BUILD_NUMBER that is not a positive whole number", () => {
		for (const bad of ["0", "1.2", "abc", "-3"])
			expect(() => buildNumber({ IOS_BUILD_NUMBER: bad })).toThrow(
				`IOS_BUILD_NUMBER must be a positive whole number, not "${bad}".`,
			);
	});
});

/**
 * The expo-font paths in app.json. npm workspaces put the font packages
 * in the root node_modules, not in apps/mobile/node_modules. A path that
 * does not exist stops the iOS prebuild.
 */
describe("expo-font paths", () => {
	it("point to files that exist", () => {
		const plugin = app.expo.plugins.find((p: unknown) => Array.isArray(p) && p[0] === "expo-font");
		const fonts = (plugin as [string, { fonts: string[] }])[1].fonts;
		expect(fonts.length).toBeGreaterThan(0);
		const missing = fonts.filter((f) => !fs.existsSync(path.resolve(__dirname, "..", f)));
		expect(missing).toEqual([]);
	});
});
