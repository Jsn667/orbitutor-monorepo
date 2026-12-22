// A test preload (`--import`) for the test scripts of packages/ui, apps/web
// and apps/desktop.
//
// Problem: when `assert.equal(element, null)` fails and `element` is a
// linkedom node in a React tree, node:assert compares and prints the whole
// DOM and React fiber graph. The process grows without an end (87 GB seen,
// and the Mac crashed). `--max-old-space-size` and `--test-timeout` do not
// stop it.
//
// Fix: the equality checks of `node:assert` and `node:assert/strict` compare
// a DOM node by identity and throw a normal AssertionError with a short text
// (at most 300 characters of each side). For all other values they call the
// original function, so nothing else changes.
//
// The best form in a test is still a boolean, a text or a count:
// `assert.ok(!host.querySelector(...))`, not `assert.equal(host.querySelector(...), null)`.
import assert from "node:assert";
import { syncBuiltinESMExports } from "node:module";

const MAX_TEXT = 300;

/** True for a DOM node (linkedom or a browser DOM), without a deep look. */
function isDomNode(value) {
	return (
		value !== null &&
		typeof value === "object" &&
		typeof value.nodeType === "number" &&
		typeof value.nodeName === "string"
	);
}

/** A short text for the failure message. It never walks the value. */
function brief(value) {
	if (isDomNode(value)) {
		let text;
		try {
			text = value.outerHTML ?? `${value.nodeName}: ${value.textContent ?? ""}`;
		} catch {
			text = String(value.nodeName);
		}
		return String(text).slice(0, MAX_TEXT);
	}
	if (value !== null && typeof value === "object") return Object.prototype.toString.call(value);
	if (typeof value === "string") return JSON.stringify(value.slice(0, MAX_TEXT));
	return String(value);
}

/** The checks to wrap. `negate`: the check passes when the two values differ. */
const CHECKS = [
	["equal", false],
	["strictEqual", false],
	["deepEqual", false],
	["deepStrictEqual", false],
	["notEqual", true],
	["notStrictEqual", true],
];

function guard(target) {
	for (const [name, negate] of CHECKS) {
		const original = target[name];
		if (typeof original !== "function" || original.domAssertGuard) continue;
		const wrapped = function (actual, expected, message) {
			if (!isDomNode(actual) && !isDomNode(expected))
				return original.call(this, actual, expected, message);
			if (Object.is(actual, expected) !== negate) return;
			if (message instanceof Error) throw message;
			throw new assert.AssertionError({
				message: message ?? `${name}: got ${brief(actual)}, expected ${brief(expected)}`,
				operator: name,
				// Short texts, so the error itself holds no DOM graph.
				actual: brief(actual),
				expected: brief(expected),
				stackStartFn: wrapped,
			});
		};
		wrapped.domAssertGuard = true;
		target[name] = wrapped;
	}
}

// node:assert/strict is assert.strict (the same object).
guard(assert);
guard(assert.strict);
// Named imports (`import { equal } from "node:assert"`) read the ESM exports.
syncBuiltinESMExports();
