import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { testImports } from "./mutate.mjs";

describe("mutate testImports", () => {
	it("keeps every --import of a test script, in order", () => {
		const script =
			"NODE_ENV=test tsx --test --import ../../scripts/test/dom-assert-guard.mjs --import ./tests/helpers/app-basics.ts tests/*.test.ts";
		assert.equal(
			testImports(script),
			"--import ../../scripts/test/dom-assert-guard.mjs --import ./tests/helpers/app-basics.ts ",
		);
	});
	it("gives an empty text for a script with no --import", () => {
		assert.equal(testImports("tsx --test tests/*.test.ts"), "");
	});
});
