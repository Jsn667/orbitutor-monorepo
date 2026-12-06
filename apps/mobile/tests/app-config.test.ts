/**
 * The iOS build number in app.config.ts. App Store Connect refuses an
 * upload with a build number that it already has, so the number must grow
 * with each build of master, and a bad override must stop the build with
 * a clear message (docs/RELEASES.md).
 */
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
