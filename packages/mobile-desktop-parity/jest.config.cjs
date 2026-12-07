// The phone's Jest setup (apps/mobile/package.json), run from the phone's
// folder so its module map, transforms, setup files and manual mocks
// (apps/mobile/__mocks__) apply unchanged, on the tests of this package.
const path = require("node:path");

const mobile = path.resolve(__dirname, "../../apps/mobile");
const { jest: config } = require("../../apps/mobile/package.json");

module.exports = {
	...config,
	rootDir: mobile,
	roots: [path.join(mobile, "__mocks__"), path.join(__dirname, "tests")],
	testMatch: ["**/*.test.ts?(x)"],
	testPathIgnorePatterns: ["/node_modules/", path.join(__dirname, "tests/integration/")],
};
