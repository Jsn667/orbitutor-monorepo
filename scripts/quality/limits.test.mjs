// Run: node --test scripts/quality/
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compare, cycles, MAX_COMPLEXITY, MAX_LINES } from "./limits.mjs";

const graph = (edges) => new Map(Object.entries(edges));
const empty = { lines: {}, complexity: {}, cycles: [] };

describe("cycles", () => {
	it("finds no cycle in a tree", () => {
		assert.deepEqual(cycles(graph({ a: ["b", "c"], b: ["c"], c: [] })), []);
	});

	it("finds each cycle once, with its files sorted", () => {
		const found = cycles(graph({ a: ["b"], b: ["c"], c: ["a"], d: ["e"], e: ["d"], f: ["a"] }));
		assert.deepEqual(found, [
			["a", "b", "c"],
			["d", "e"],
		]);
	});

	it("ignores a file that imports itself", () => {
		assert.deepEqual(cycles(graph({ a: ["a"] })), []);
	});
});

describe("compare", () => {
	it("allows files at or under the limits", () => {
		const current = { lines: { a: MAX_LINES }, complexity: { a: MAX_COMPLEXITY }, cycles: [] };
		assert.deepEqual(compare(current, empty).problems, []);
	});

	it("reports a new file over a limit", () => {
		const current = {
			lines: { a: MAX_LINES + 1 },
			complexity: { b: MAX_COMPLEXITY + 1 },
			cycles: [],
		};
		assert.equal(compare(current, empty).problems.length, 2);
	});

	it("allows a file at its exception, and reports it above its exception", () => {
		const baseline = { ...empty, lines: { a: 700 } };
		assert.deepEqual(compare({ ...empty, lines: { a: 700 } }, baseline).problems, []);
		assert.match(
			compare({ ...empty, lines: { a: 701 } }, baseline).problems[0],
			/above its exception 700/,
		);
	});

	it("lowers an exception, and never raises one", () => {
		const baseline = { ...empty, lines: { a: 700, b: 900 } };
		const { next } = compare({ ...empty, lines: { a: 650, b: 950 } }, baseline);
		assert.equal(next.lines.a, 650);
		assert.equal(next.lines.b, 900);
	});

	it("removes an exception that is no longer needed", () => {
		const { next } = compare({ ...empty, lines: { a: 100 } }, { ...empty, lines: { a: 700 } });
		assert.deepEqual(next.lines, {});
	});

	it("allows a known cycle and a smaller part of it, and reports a new or larger one", () => {
		const baseline = { ...empty, cycles: [["a", "b", "c"]] };
		assert.deepEqual(compare({ ...empty, cycles: [["a", "b", "c"]] }, baseline).problems, []);
		assert.deepEqual(compare({ ...empty, cycles: [["a", "b"]] }, baseline).problems, []);
		assert.equal(compare({ ...empty, cycles: [["a", "b", "d"]] }, baseline).problems.length, 1);
		assert.equal(compare({ ...empty, cycles: [["x", "y"]] }, baseline).problems.length, 1);
	});
});

describe("bundle budget", async () => {
	const { clientBytes, lowered } = await import("./bundle.mjs");
	const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");

	it("counts the gzip size of .js files only, in all folders", async () => {
		const dir = mkdtempSync(join(tmpdir(), "bundle-"));
		try {
			mkdirSync(join(dir, "chunks"));
			writeFileSync(join(dir, "chunks", "a.js"), "x".repeat(10000));
			writeFileSync(join(dir, "b.css"), "y".repeat(10000));
			const { gzipSync } = await import("node:zlib");
			assert.equal(clientBytes(dir), gzipSync("x".repeat(10000), { level: 9 }).length);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("rounds a new budget up to 10 KB, lowers an old one, and never raises it", () => {
		assert.equal(lowered(1, undefined), 10240);
		assert.equal(lowered(20000, 40960), 20480);
		assert.equal(lowered(50000, 40960), 40960);
	});
});

describe("mutation test selection", async () => {
	const { importNames, importsModule } = await import("./mutate.mjs");

	it("gives the file name and the package path of a core file", () => {
		assert.deepEqual(importNames("packages/core/src/srs.ts"), ["srs", "@orbitutor/core/srs"]);
		assert.deepEqual(importNames("packages/server/src/agent/x.ts"), [
			"x",
			"@orbitutor/server/agent/x",
		]);
	});

	it("matches a package import and a relative import, and not a longer name", () => {
		assert.ok(importsModule(`import { a } from "@orbitutor/core/srs";`, "@orbitutor/core/srs"));
		assert.ok(importsModule(`import { a } from "../src/lib/srs.ts";`, "srs"));
		assert.ok(importsModule(`const a = await import("./srs");`, "srs"));
		assert.ok(
			!importsModule(`import { a } from "@orbitutor/core/srs-extra";`, "@orbitutor/core/srs"),
		);
		assert.ok(!importsModule(`import { a } from "../src/lib/my-srs";`, "srs"));
		assert.ok(!importsModule(`// mentions srs only`, "srs"));
		assert.ok(
			!importsModule(`import srs from "srs";`, "srs"),
			"a bare npm package with the same name is not the local file",
		);
	});
});
