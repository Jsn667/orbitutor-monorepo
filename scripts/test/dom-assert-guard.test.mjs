// Tests for dom-assert-guard.mjs. Each case runs in a child process with the
// guard loaded by `--import`, the same way as the test scripts load it.
//
// DANGER: without the guard, a failing `assert.equal(element, null)` makes
// node:assert print the whole linkedom and React tree, and the process grows
// without an end (87 GB seen). Thus each child gets a small heap limit and a
// kill after KILL_MS, and the test keeps only the end of its output, so a red
// run fails fast and cannot grow.
import { spawn } from "node:child_process";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const GUARD = path.join(here, "dom-assert-guard.mjs");
const ROOT = path.resolve(here, "../..");
// Long enough for a loaded machine to load React; the heap limit stops a red run first.
const KILL_MS = 15_000;
/** The output of a child that the test keeps (the end of it). */
const MAX_OUTPUT = 64 * 1024;
const tail = (text, chunk) => (text + chunk).slice(-MAX_OUTPUT);

/** A React tree in linkedom, then `body`. Prints one JSON line with the result. */
const program = (body) => `
import { createRequire } from "node:module";
const require = createRequire(${JSON.stringify(path.join(ROOT, "package.json"))});
const { parseHTML } = require("linkedom");
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
const React = require("react");
const { createRoot } = require("react-dom/client");
const host = document.createElement("div");
document.body.append(host);
await React.act(async () => createRoot(host).render(React.createElement("div", null,
	...Array.from({ length: 30 }, (_, i) => React.createElement("button", { key: i, "data-testid": "b" + i, onClick() {} }, "x" + i)))));
const el = host.querySelector('[data-testid="b3"]');
const other = host.querySelector('[data-testid="b4"]');
const out = (result) => console.log("RESULT " + JSON.stringify(result));
${body}
`;

/** Runs `body` in a child with the guard (or, for a value with no DOM node,
 *  without it). The child starts in its own process group, and the test kills
 *  the whole group after KILL_MS, so no process of the child stays as an orphan. */
function run(body, { guard = true } = {}) {
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[
				"--max-old-space-size=512",
				...(guard ? ["--import", GUARD] : []),
				"--input-type=module",
				"-e",
				program(body),
			],
			{
				cwd: ROOT,
				detached: true,
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d) => (stdout = tail(stdout, d)));
		child.stderr.on("data", (d) => (stderr = tail(stderr, d)));
		const killGroup = () => {
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {
				// The group has already ended.
			}
		};
		const timer = setTimeout(killGroup, KILL_MS);
		child.on("close", (code, signal) => {
			clearTimeout(timer);
			killGroup();
			const line = stdout.split("\n").findLast((l) => l.startsWith("RESULT ")) ?? "";
			resolve({
				code,
				signal,
				stderr,
				result: line ? JSON.parse(line.slice("RESULT ".length)) : null,
			});
		});
	});
}

/** Catches the assert error of `call` and reports its kind and message. */
const check = (call) => `
try { ${call}; out({ threw: false }); }
catch (error) { out({ threw: true, name: error.name, code: error.code, length: error.message.length, message: error.message }); }
`;

const ok = (r) => {
	assert.equal(
		r.signal,
		null,
		`the child was killed (it ran over ${KILL_MS} ms, or out of memory)`,
	);
	assert.equal(r.code, 0, r.stderr.slice(0, 500));
	assert.ok(r.result, "the child printed no result");
	return r.result;
};

describe("dom-assert-guard", () => {
	for (const [module, call] of [
		["node:assert/strict", "equal"],
		["node:assert", "strictEqual"],
		["node:assert", "deepEqual"],
		["node:assert/strict", "deepStrictEqual"],
	]) {
		it(`${module} ${call}(element, null) fails fast with a short message`, async () => {
			const r = ok(
				await run(
					`const a = (await import("${module}")).default;\n${check(`a.${call}(el, null)`)}`,
				),
			);
			assert.equal(r.threw, true);
			assert.equal(r.name, "AssertionError");
			assert.equal(r.code, "ERR_ASSERTION");
			assert.ok(r.length < 1000, `message has ${r.length} characters`);
			assert.match(r.message, /<button/);
		});
	}

	it("document.activeElement against another element fails fast with a short message", async () => {
		const r = ok(
			await run(`const a = (await import("node:assert/strict")).default;
el.focus?.();
${check("a.equal(document.activeElement, other)")}`),
		);
		assert.equal(r.threw, true);
		assert.equal(r.name, "AssertionError");
		assert.ok(r.length < 1000, `message has ${r.length} characters`);
	});

	for (const [label, call] of [
		["deepEqual of an array of elements", "a.deepEqual([...host.querySelectorAll('button')], [])"],
		["deepStrictEqual of a NodeList", "a.deepStrictEqual(host.querySelectorAll('button'), [])"],
		["deepEqual of an object that holds an element", "a.deepEqual({ el }, { el: null })"],
		["notDeepEqual of the same element", "a.notDeepEqual(el, el)"],
		[
			"deepEqual of a hole against undefined next to an element",
			"a.deepEqual([, el], [undefined, el])",
		],
		["notDeepStrictEqual of the same array of elements", "a.notDeepStrictEqual([el], [el])"],
		["partialDeepStrictEqual of an element", "a.partialDeepStrictEqual(el, { id: 'x' })"],
		["equal of an array that holds an element", "a.equal([el], [el])"],
	]) {
		it(`${label} fails fast with a short message`, async () => {
			const r = ok(
				await run(`const a = (await import("node:assert/strict")).default;\n${check(call)}`),
			);
			assert.equal(r.threw, true);
			assert.equal(r.name, "AssertionError");
			assert.ok(r.length < 1000, `message has ${r.length} characters`);
		});
	}

	it("compares containers of elements item by item", async () => {
		const r = ok(
			await run(`
const a = (await import("node:assert/strict")).default;
const loose = (await import("node:assert")).default;
const passes = (f) => { try { f(); return true; } catch { return false; } };
out([
	passes(() => a.deepEqual([el, other], [el, other])), passes(() => a.deepStrictEqual({ el, n: 1 }, { el, n: 1 })),
	passes(() => a.deepEqual([el, other], [other, el])), passes(() => a.notDeepEqual([el], [other])),
	passes(() => loose.deepEqual({ el, n: 1 }, { el, n: "1" })), passes(() => a.deepEqual({ el, n: 1 }, { el, n: "1" })),
]);`),
		);
		assert.deepEqual(r, [true, true, false, true, true, false]);
	});

	it("works through a named import from node:assert/strict and through t.assert", async () => {
		const r = ok(
			await run(`
const { equal } = await import("node:assert/strict");
const { test } = await import("node:test");
const results = [];
try { equal(el, null); results.push("passed"); } catch (e) { results.push(e.message.length < 1000 ? "short" : "long"); }
await test("t.assert", (t) => {
	try { t.assert.equal(el, null); results.push("passed"); } catch (e) { results.push(e.message.length < 1000 ? "short" : "long"); }
});
out(results);`),
		);
		assert.deepEqual(r, ["short", "short"]);
	});

	it("starts the stack of a plain failure at the caller, not in the guard", async () => {
		const r = ok(
			await run(`
const a = (await import("node:assert/strict")).default;
try { a.equal(1, 2); } catch (e) { out({ first: e.stack.split("\\n").find((l) => l.trim().startsWith("at ")) ?? "", head: e.stack.split("\\n")[0] }); }`),
		);
		assert.doesNotMatch(r.first, /dom-assert-guard/);
		assert.match(r.head, /AssertionError/);
	});

	describe("calls no getter of the checked values", () => {
		// A plain object whose getter counts its reads (like a test's spy on a store).
		const counter = `
const a = (await import("node:assert/strict")).default;
const loose = (await import("node:assert")).default;
let reads = 0;
const spy = () => ({ get content() { reads++; return [1]; }, id: 1 });
const history = spy();
const run = (f) => { const before = reads; try { f(); } catch {} return reads - before; };`;

		it("reads nothing in a passing equal, strictEqual, notEqual or notStrictEqual", async () => {
			const r = ok(
				await run(`${counter}
out([
	run(() => a.notEqual({ messages: [] }, history)), run(() => a.notStrictEqual(history, spy())),
	run(() => loose.equal(history, history)), run(() => a.strictEqual(history, history)),
]);`),
			);
			assert.deepEqual(r, [0, 0, 0, 0]);
		});

		it("reads nothing in a failing check with an element, and no more than node:assert without one", async () => {
			const r = ok(
				await run(
					`${counter}\nout([run(() => a.equal(el, history)), run(() => a.notEqual(el, el))]);`,
				),
			);
			assert.deepEqual(r, [0, 0]);
			const body = `${counter}\nout([run(() => a.notEqual(history, history)), run(() => a.equal(history, {}))]);`;
			assert.deepEqual(ok(await run(body)), ok(await run(body, { guard: false })));
		});

		it("reads no more in deepEqual and deepStrictEqual than node:assert itself", async () => {
			const body = `${counter}
out([
	run(() => a.deepEqual(history, spy())), run(() => loose.deepEqual(history, spy())),
	run(() => a.deepStrictEqual({ h: history }, { h: spy() })),
]);`;
			assert.deepEqual(ok(await run(body)), ok(await run(body, { guard: false })));
		});

		it("reads no getter of a container that holds an element", async () => {
			const r = ok(
				await run(`${counter}
out([
	run(() => a.deepEqual({ el, history }, { el, history })), run(() => a.deepEqual({ el, history }, { el: other, history })),
	run(() => a.deepEqual([el, history], [el, history])),
]);`),
			);
			assert.deepEqual(r, [0, 0, 0]);
		});

		it("compares two different getters next to an element by their values, as node:assert does", async () => {
			const r = ok(
				await run(`${counter}
const passes = (f) => { try { f(); return true; } catch { return false; } };
out([passes(() => a.deepStrictEqual({ el, h: spy() }, { el, h: spy() })), passes(() => a.deepStrictEqual({ el, h: spy() }, { el, h: { get content() { return [2]; }, id: 1 } }))]);`),
			);
			assert.deepEqual(r, [true, false]);
		});

		it("gives the same results as node:assert for plain values", async () => {
			const body = `
const a = (await import("node:assert/strict")).default;
const loose = (await import("node:assert")).default;
const result = (f) => { try { f(); return "pass"; } catch (e) { return e.code ?? e.name; } };
const boxed = { valueOf: () => 1 };
out([
	result(() => a.equal(0, -0)), result(() => loose.equal(0, -0)), result(() => a.strictEqual(NaN, NaN)),
	result(() => loose.notEqual(NaN, NaN)), result(() => a.equal(null, undefined)), result(() => loose.equal(null, undefined)),
	result(() => loose.equal(boxed, 1)), result(() => loose.notEqual(boxed, 1)), result(() => a.equal(boxed, 1)),
	result(() => loose.equal(undefined)), result(() => loose.notEqual(1)), result(() => a.strictEqual()), result(() => a.notStrictEqual(1)),
	result(() => loose.equal(1, "1")), result(() => loose.equal(1n, 1)), result(() => a.deepEqual([, 1], [undefined, 1])),
]);`;
			assert.deepEqual(ok(await run(body)), ok(await run(body, { guard: false })));
		});

		it("keeps the loose rule of equal and notEqual for plain values", async () => {
			const r = ok(
				await run(`
const loose = (await import("node:assert")).default;
const passes = (f) => { try { f(); return true; } catch { return false; } };
out([
	passes(() => loose.equal(1, "1")), passes(() => loose.equal(null, undefined)), passes(() => loose.equal(NaN, NaN)),
	passes(() => loose.notEqual(1, "1")), passes(() => loose.notEqual(1, 2)), passes(() => loose.equal(1, 2)),
]);`),
			);
			assert.deepEqual(r, [true, true, true, false, true, false]);
		});
	});

	it("keeps a custom message", async () => {
		const r = ok(
			await run(
				`const a = (await import("node:assert/strict")).default;\n${check(`a.equal(el, null, "no b3 button")`)}`,
			),
		);
		assert.equal(r.message, "no b3 button");
	});

	it("works through a named import and through assert.strict", async () => {
		const r = ok(
			await run(`
const { equal, strict } = await import("node:assert");
const results = [];
for (const fn of [equal, strict.equal]) { try { fn(el, null); results.push("passed"); } catch (e) { results.push(e.message.length < 1000 ? "short" : "long"); } }
out(results);`),
		);
		assert.deepEqual(r, ["short", "short"]);
	});

	it("passes for the same element, and notEqual compares by identity", async () => {
		const r = ok(
			await run(`
const a = (await import("node:assert/strict")).default;
const passes = (f) => { try { f(); return true; } catch { return false; } };
out({
	same: passes(() => a.equal(el, el)) && passes(() => a.deepStrictEqual(el, el)),
	notEqualOther: passes(() => a.notEqual(el, other)) && passes(() => a.notStrictEqual(el, null)),
	notEqualSame: passes(() => a.notEqual(el, el)),
});`),
		);
		assert.deepEqual(r, { same: true, notEqualOther: true, notEqualSame: false });
	});

	it("does not change the checks of plain values", async () => {
		const r = ok(
			await run(`
const a = (await import("node:assert/strict")).default;
const loose = (await import("node:assert")).default;
const passes = (f) => { try { f(); return true; } catch { return false; } };
out([
	passes(() => a.equal(1, 1)), passes(() => a.equal(1, "1")), passes(() => loose.equal(1, "1")),
	passes(() => a.deepEqual({ x: [1] }, { x: [1] })), passes(() => a.deepEqual({ x: 1 }, { x: 2 })),
	passes(() => a.notEqual(1, 2)), passes(() => a.equal(el !== null, true)), passes(() => a.equal(null, null)),
]);`),
		);
		assert.deepEqual(r, [true, false, true, true, false, true, true, true]);
	});
});
