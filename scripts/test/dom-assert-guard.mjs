// A test preload (`--import`) for the test scripts of packages/ui, apps/web
// and apps/desktop.
//
// Problem: when `assert.equal(element, null)` fails and `element` is a
// linkedom node in a React tree, node:assert compares and prints the whole
// DOM and React fiber graph. The process grows without an end (87 GB seen,
// and the Mac crashed). `--max-old-space-size` and `--test-timeout` do not
// stop it.
//
// Fix: the equality checks of `node:assert` and `node:assert/strict` (also
// through named imports and `t.assert` of node:test) look for a DOM node in
// each value: the value itself, or an item of an array, a NodeList or a plain
// object, to a small depth. When they find one, they compare without the
// original function: a node only by identity, an array or a plain object item
// by item. A failure throws a normal AssertionError with a short text (at most
// 300 characters of each side). For all other values they call the original
// function, so nothing else changes.
//
// Limits: a node deeper than MAX_DEPTH, or in another kind of object (a Map,
// a class instance), is not found. `partialDeepStrictEqual` with a node is
// compared like `deepStrictEqual`. Thus this is only a second guard. The best
// form in a test is a boolean, a text or a count:
// `assert.ok(!host.querySelector(...))`, not `assert.equal(host.querySelector(...), null)`.
import assert from "node:assert";
import { syncBuiltinESMExports } from "node:module";

const MAX_TEXT = 300;
/** How deep the search for a DOM node goes into arrays and plain objects. */
const MAX_DEPTH = 3;
/** How many items the search looks at in all, so a big value stays cheap. */
const MAX_ITEMS = 2000;

/** True for a DOM node (linkedom or a browser DOM), without a deep look. */
function isDomNode(value) {
	return (
		value !== null &&
		typeof value === "object" &&
		typeof value.nodeType === "number" &&
		typeof value.nodeName === "string"
	);
}

/** A NodeList or an HTMLCollection. */
function isNodeList(value) {
	return (
		value !== null &&
		typeof value === "object" &&
		!isDomNode(value) &&
		typeof value.length === "number" &&
		typeof value.item === "function"
	);
}

function isPlainObject(value) {
	if (value === null || typeof value !== "object") return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/** The items of a list or a plain object, or null for another value. */
function itemsOf(value) {
	if (Array.isArray(value)) return value;
	if (isNodeList(value)) return Array.from(value);
	if (isPlainObject(value)) return Object.values(value);
	return null;
}

/** True when `value` is a DOM node or holds one within MAX_DEPTH. */
function holdsDom(value, depth = 0, budget = { left: MAX_ITEMS }) {
	if (isDomNode(value) || isNodeList(value)) return true;
	if (depth >= MAX_DEPTH) return false;
	const items = itemsOf(value);
	if (!items) return false;
	for (const item of items) {
		if (--budget.left < 0) return false;
		if (holdsDom(item, depth + 1, budget)) return true;
	}
	return false;
}

/**
 * Deep equality where a DOM node equals only itself. Arrays and NodeLists
 * compare item by item, plain objects key by key. Other values go to the
 * original deep check (they hold no node within the depth that was searched).
 */
function sameDeep(a, b, originalDeep, depth = 0) {
	if (Object.is(a, b)) return true;
	if (isDomNode(a) || isDomNode(b)) return false;
	if (depth >= MAX_DEPTH) return false;
	const listA = Array.isArray(a) || isNodeList(a);
	const listB = Array.isArray(b) || isNodeList(b);
	if (listA || listB) {
		if (!listA || !listB) return false;
		const x = Array.from(a);
		const y = Array.from(b);
		return (
			x.length === y.length && x.every((item, i) => sameDeep(item, y[i], originalDeep, depth + 1))
		);
	}
	if (isPlainObject(a) || isPlainObject(b)) {
		if (!isPlainObject(a) || !isPlainObject(b)) return false;
		const keys = Object.keys(a);
		if (keys.length !== Object.keys(b).length) return false;
		return keys.every(
			(key) => Object.hasOwn(b, key) && sameDeep(a[key], b[key], originalDeep, depth + 1),
		);
	}
	try {
		originalDeep(a, b);
		return true;
	} catch {
		return false;
	}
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
	if (Array.isArray(value)) return `Array(${value.length})`;
	if (value !== null && typeof value === "object") return Object.prototype.toString.call(value);
	if (typeof value === "string") return JSON.stringify(value.slice(0, MAX_TEXT));
	return String(value);
}

/**
 * The checks to wrap.
 * - `negate`: the check passes when the two values differ.
 * - `deep`: compare containers item by item (else only by identity).
 * - `strict`: the original deep check to use for leaves without a node.
 */
const CHECKS = [
	{ name: "equal", negate: false, deep: false },
	{ name: "strictEqual", negate: false, deep: false },
	{ name: "notEqual", negate: true, deep: false },
	{ name: "notStrictEqual", negate: true, deep: false },
	{ name: "deepEqual", negate: false, deep: true, leaf: "deepEqual" },
	{ name: "deepStrictEqual", negate: false, deep: true, leaf: "deepStrictEqual" },
	{ name: "notDeepEqual", negate: true, deep: true, leaf: "deepEqual" },
	{ name: "notDeepStrictEqual", negate: true, deep: true, leaf: "deepStrictEqual" },
	{ name: "partialDeepStrictEqual", negate: false, deep: true, leaf: "deepStrictEqual" },
];

function guard(target) {
	const originals = Object.fromEntries(CHECKS.map(({ name }) => [name, target[name]]));
	for (const { name, negate, deep, leaf } of CHECKS) {
		const original = originals[name];
		if (typeof original !== "function" || original.domAssertGuard) continue;
		const wrapped = function (...args) {
			const [actual, expected, message] = args;
			if (!holdsDom(actual) && !holdsDom(expected)) {
				try {
					// The same arguments: Node refuses an explicit `undefined` message.
					return original.apply(this, args);
				} catch (error) {
					// Start the stack at the caller, not in this file.
					if (error instanceof assert.AssertionError) Error.captureStackTrace(error, wrapped);
					throw error;
				}
			}
			const same = deep
				? sameDeep(actual, expected, originals[leaf] ?? assert.deepStrictEqual)
				: Object.is(actual, expected);
			if (same !== negate) return;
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

// node:assert/strict is assert.strict (the same object), with its own copies of the checks.
guard(assert);
guard(assert.strict);
// Named imports (`import { equal } from "node:assert"`) read the ESM exports.
syncBuiltinESMExports();
