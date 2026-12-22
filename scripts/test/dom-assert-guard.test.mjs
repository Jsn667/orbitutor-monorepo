// Tests for dom-assert-guard.mjs. Each case runs in a child process with the
// guard loaded by `--import`, the same way as the test scripts load it.
//
// DANGER: without the guard, a failing `assert.equal(element, null)` makes
// node:assert print the whole linkedom and React tree, and the process grows
// without an end (87 GB seen). Thus each child gets a small heap limit and a
// kill after 5 seconds, so a red run fails fast and cannot grow.
import { spawn } from "node:child_process";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const GUARD = path.join(here, "dom-assert-guard.mjs");
const ROOT = path.resolve(here, "../..");
const KILL_MS = 5000;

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
const out = (result) => console.log(JSON.stringify(result));
${body}
`;

/** Runs `body` in a child with the guard. The child starts in its own process
 *  group, and the test kills the whole group after KILL_MS, so no process of
 *  the child stays as an orphan. */
function run(body) {
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			["--max-old-space-size=512", "--import", GUARD, "--input-type=module", "-e", program(body)],
			{
				cwd: ROOT,
				detached: true,
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d) => (stdout += d));
		child.stderr.on("data", (d) => (stderr += d));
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
			const line = stdout.trim().split("\n").pop() ?? "";
			resolve({ code, signal, stderr, result: /^[[{]/.test(line) ? JSON.parse(line) : null });
		});
	});
}

/** Catches the assert error of `call` and reports its kind and message. */
const check = (call) => `
try { ${call}; out({ threw: false }); }
catch (error) { out({ threw: true, name: error.name, code: error.code, length: error.message.length, message: error.message }); }
`;

const ok = (r) => {
	assert.equal(r.signal, null, `the child was killed (it ran over ${KILL_MS} ms)`);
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
