/// <reference types="node" />
/**
 * src/shims/node-crypto.ts must give byte-identical results to Node's
 * crypto for what the shared code uses. The strongest check, the desktop's
 * real coverage fingerprint over the golden fixture chats, is in
 * packages/mobile-desktop-parity (node-crypto-fingerprint.test.ts).
 */
import nodeCrypto from "node:crypto";
import * as shim from "@/shims/node-crypto";

const nodeHex = (...parts: (string | Uint8Array)[]) => {
	const h = nodeCrypto.createHash("sha256");
	for (const p of parts) h.update(p);
	return h.digest("hex");
};
const shimHex = (...parts: (string | Uint8Array)[]) => {
	const h = shim.createHash("sha256");
	for (const p of parts) h.update(p);
	return h.digest("hex");
};

describe('createHash("sha256")', () => {
	it.each([
		["empty", [""]],
		["ascii", ["hello world"]],
		["unicode and emoji", ["Ångström — 東京 🌊 $\\frac{1}{2}$"]],
		["several updates", ["a", "b", JSON.stringify(["assistant", ["line 1", "line 2"]])]],
		["bytes", [new Uint8Array([0, 1, 2, 255])]],
		["long input", ["x".repeat(100_000)]],
	])("matches Node for %s", (_name, parts) => {
		expect(shimHex(...(parts as (string | Uint8Array)[]))).toBe(
			nodeHex(...(parts as (string | Uint8Array)[])),
		);
	});

	it("returns raw bytes without an encoding", () => {
		const raw = shim.createHash("sha256").update("abc").digest() as Uint8Array;
		expect(Buffer.from(raw).toString("hex")).toBe(nodeHex("abc"));
	});

	it("refuses other algorithms with a clear message", () => {
		expect(() => shim.createHash("md5")).toThrow("only sha256");
	});
});

describe("randomBytes and randomUUID", () => {
	it("gives hex of the right length and differs between calls", () => {
		const a = shim.randomBytes(6).toString("hex");
		const b = shim.randomBytes(6).toString("hex");
		expect(a).toMatch(/^[0-9a-f]{12}$/);
		expect(a).not.toBe(b);
		expect(() => shim.randomBytes(2).toString("base64")).toThrow('only "hex"');
	});

	// The native code reads the name of the class, and the app quits for another name.
	it("gives only a plain Uint8Array to getRandomValues", () => {
		const native = jest.spyOn(globalThis.crypto, "getRandomValues");
		const bytes = shim.randomBytes(6);
		const [given] = native.mock.calls[0]!;
		native.mockRestore();
		expect(given!.constructor.name).toBe("Uint8Array");
		expect(bytes.toString("hex")).toBe(Buffer.from(given as Uint8Array).toString("hex"));
	});

	it("gives a v4 UUID", () => {
		expect(shim.randomUUID()).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
	});
});
