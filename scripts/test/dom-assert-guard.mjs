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
// No side effects: a passing equal, strictEqual, notEqual or notStrictEqual
// looks into nothing, and the search reads property descriptors, so it calls
// no getter. The item-by-item compare next to a node reads a getter as
// node:assert does.
//
// Limits:
// - A node deeper than MAX_DEPTH, under a getter, or in another kind of
//   object (a Map, a class instance) is not found.
// - The checks for a node read `nodeType`, `nodeName`, `length` and `item`, so
//   a getter or a Proxy with these names runs on a failing check.
// - Next to a node, the compare ignores symbol keys and the prototype of a
//   plain object, and `partialDeepStrictEqual` works like `deepStrictEqual`.
// Thus this is only a second guard. The best form in a test is a boolean, a
// text or a count:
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

/** True for a property with a getter or a setter. The guard never calls one. */
const isAccessor = (descriptor) => !("value" in descriptor);

/**
 * The own data properties of an array or a plain object, as [key, descriptor]
 * pairs (enumerable ones only, like node:assert). It reads descriptors, so it
 * calls no getter.
 */
function propertiesOf(value) {
	return Object.entries(Object.getOwnPropertyDescriptors(value)).filter(
		([key, descriptor]) => descriptor.enumerable && !(Array.isArray(value) && key === "length"),
	);
}

/** The data items of a list or a plain object (no getter runs), or null for another value. */
function itemsOf(value) {
	if (isNodeList(value)) return Array.from(value);
	if (!Array.isArray(value) && !isPlainObject(value)) return null;
	return propertiesOf(value)
		.filter(([, descriptor]) => !isAccessor(descriptor))
		.map(([, descriptor]) => descriptor.value);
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
	if (isNodeList(a) || isNodeList(b)) {
		// A NodeList holds only nodes: compare it with a list item by item.
		const listA = isNodeList(a) || Array.isArray(a);
		const listB = isNodeList(b) || Array.isArray(b);
		if (!listA || !listB) return false;
		const x = Array.from(a);
		const y = Array.from(b);
		return (
			x.length === y.length && x.every((item, i) => sameDeep(item, y[i], originalDeep, depth + 1))
		);
	}
	const containerA = Array.isArray(a) || isPlainObject(a);
	const containerB = Array.isArray(b) || isPlainObject(b);
	if (containerA || containerB) {
		if (!containerA || !containerB || Array.isArray(a) !== Array.isArray(b)) return false;
		if (Array.isArray(a) && a.length !== b.length) return false;
		const x = propertiesOf(a);
		const y = new Map(propertiesOf(b));
		if (x.length !== y.size) return false;
		return x.every(([key, da]) => {
			const db = y.get(key);
			if (!db) return false;
			// The same accessor functions are equal without a call. Else read the
			// values, as node:assert does (this compare runs only next to a DOM node).
			if (isAccessor(da) && isAccessor(db) && da.get === db.get && da.set === db.set) return true;
			const va = isAccessor(da) ? da.get?.call(a) : da.value;
			const vb = isAccessor(db) ? db.get?.call(b) : db.value;
			return sameDeep(va, vb, originalDeep, depth + 1);
		});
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
 * - `leaf`: the original deep check to use for values without a node.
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

/** The result of equal, strictEqual, notEqual or notStrictEqual, as node:assert
 *  decides it, without a look into the values. */
function shallowPasses(name, negate, strict, actual, expected) {
	const same =
		strict || name === "strictEqual" || name === "notStrictEqual"
			? Object.is(actual, expected)
			: actual == expected || (Number.isNaN(actual) && Number.isNaN(expected));
	return same !== negate;
}

function guard(target, strict) {
	const originals = Object.fromEntries(CHECKS.map(({ name }) => [name, target[name]]));
	for (const { name, negate, deep, leaf } of CHECKS) {
		const original = originals[name];
		if (typeof original !== "function" || original.domAssertGuard) continue;
		const wrapped = function (...args) {
			const [actual, expected, message] = args;
			// equal and the like compare by identity (or loose ==): a pass needs no look into the values.
			// With fewer than 2 arguments, node:assert throws ERR_MISSING_ARGS.
			if (!deep && args.length >= 2 && shallowPasses(name, negate, strict, actual, expected))
				return;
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
			if (deep && sameDeep(actual, expected, originals[leaf]) !== negate) return;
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
guard(assert, false);
guard(assert.strict, true);
// Named imports (`import { equal } from "node:assert"`) read the ESM exports.
syncBuiltinESMExports();
