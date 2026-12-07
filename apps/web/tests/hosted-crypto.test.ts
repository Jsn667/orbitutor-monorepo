/**
 * Hosted per-user secrets (WS4): src/server/hosted/crypto.ts envelope
 * encryption and scripts/rewrap-deks.ts KEK rotation. The KEK ring is built
 * in memory, so no env or database is needed.
 */

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { describe, it } from "node:test";
import {
	KekRing,
	SecretCryptoError,
	createDek,
	decryptSecret,
	encryptSecret,
	loadKekRing,
	unwrapDek,
	wrapDek,
} from "../src/server/hosted/crypto.ts";
import { type DekRepository, type QueryClient, type StoredDek, pgDekRepository, rewrapDeks } from "../scripts/rewrap-deks.ts";

const k1 = randomBytes(32);
const k2 = randomBytes(32);
const ring = (active = 1) => new KekRing(new Map([[1, k1], [2, k2]]), active);
const flip = (buf: Uint8Array, at: number) => {
	const copy = Buffer.from(buf);
	copy[at] = (copy[at] ?? 0) ^ 0x01;
	return copy;
};
const DECRYPT = { name: "SecretCryptoError", message: "secret could not be decrypted" };
const UNWRAP = { name: "SecretCryptoError", message: "data key could not be unwrapped" };

describe("KEK ring from env", () => {
	const b64 = (buf: Buffer) => buf.toString("base64");

	it("loads every version and the active one", () => {
		const r = loadKekRing({ ORBITUTOR_KEK_V1: b64(k1), ORBITUTOR_KEK_V2: b64(k2), ORBITUTOR_KEK_ACTIVE: "2" });
		assert.equal(r.active, 2);
		assert.deepEqual(r.versions, [1, 2]);
		assert.deepEqual(r.key(1), k1);
	});

	const bad: [string, Record<string, string | undefined>, RegExp][] = [
		["missing active", { ORBITUTOR_KEK_V1: b64(k1) }, /ORBITUTOR_KEK_ACTIVE is not set/],
		["empty active", { ORBITUTOR_KEK_V1: b64(k1), ORBITUTOR_KEK_ACTIVE: "" }, /ORBITUTOR_KEK_ACTIVE is not set/],
		["active not configured", { ORBITUTOR_KEK_V1: b64(k1), ORBITUTOR_KEK_ACTIVE: "2" }, /ORBITUTOR_KEK_V2 is not set/],
		["non-numeric active", { ORBITUTOR_KEK_V1: b64(k1), ORBITUTOR_KEK_ACTIVE: "one" }, /ORBITUTOR_KEK_ACTIVE must be/],
		["zero version", { ORBITUTOR_KEK_V0: b64(k1), ORBITUTOR_KEK_ACTIVE: "0" }, /ORBITUTOR_KEK_V0 must be/],
		["padded version", { ORBITUTOR_KEK_V01: b64(k1), ORBITUTOR_KEK_ACTIVE: "1" }, /ORBITUTOR_KEK_V01 must be/],
		["too short", { ORBITUTOR_KEK_V1: b64(randomBytes(31)), ORBITUTOR_KEK_ACTIVE: "1" }, /ORBITUTOR_KEK_V1 must be base64 of exactly 32 bytes/],
		["too long", { ORBITUTOR_KEK_V1: b64(randomBytes(33)), ORBITUTOR_KEK_ACTIVE: "1" }, /exactly 32 bytes/],
		["not base64", { ORBITUTOR_KEK_V1: `${b64(k1).slice(0, 42)}!=`, ORBITUTOR_KEK_ACTIVE: "1" }, /exactly 32 bytes/],
		["trailing newline", { ORBITUTOR_KEK_V1: `${b64(k1)}\n`, ORBITUTOR_KEK_ACTIVE: "1" }, /exactly 32 bytes/],
		["hex instead of base64", { ORBITUTOR_KEK_V1: k1.toString("hex"), ORBITUTOR_KEK_ACTIVE: "1" }, /exactly 32 bytes/],
	];
	for (const [label, env, message] of bad) {
		it(`refuses ${label} without echoing key material`, () => {
			assert.throws(
				() => loadKekRing(env),
				(err: unknown) => {
					assert.ok(err instanceof SecretCryptoError);
					assert.match(err.message, message);
					for (const value of Object.values(env)) {
						if (value && value.length > 8) assert.ok(!err.message.includes(value.trim()), "message echoes a key");
					}
					return true;
				},
			);
		});
	}

	it("does not show key bytes when the ring is logged", () => {
		const shown = inspect(ring(), { depth: 10 }) + JSON.stringify(ring());
		assert.ok(!shown.includes(k1.toString("hex")) && !shown.includes(k1.toString("base64")));
		assert.ok(!shown.includes(String(k1[0]) + ", " + String(k1[1])));
	});

	it("destroy zeroes the keys", () => {
		const r = ring();
		const key = r.key(1);
		r.destroy();
		assert.ok(key?.every((b) => b === 0));
		assert.equal(r.key(1), undefined);
	});
});

describe("DEK wrapping", () => {
	it("round-trips with the active KEK and a versioned format", () => {
		const dek = createDek();
		assert.equal(dek.length, 32);
		const { kekVersion, wrapped } = wrapDek(ring(2), dek, "user-a");
		assert.equal(kekVersion, 2);
		assert.equal(wrapped.length, 1 + 12 + 32 + 16);
		assert.equal(wrapped[0], 0x01);
		assert.deepEqual(unwrapDek(ring(2), wrapped, 2, "user-a"), dek);
		assert.ok(!wrapped.includes(dek), "wrapped DEK contains the raw DEK");
	});

	it("uses a fresh nonce each time", () => {
		const dek = createDek();
		assert.notDeepEqual(wrapDek(ring(), dek, "u").wrapped, wrapDek(ring(), dek, "u").wrapped);
		assert.notDeepEqual(createDek(), createDek());
	});

	it("fails on tampering, wrong user or wrong KEK version", () => {
		const { wrapped } = wrapDek(ring(1), createDek(), "user-a");
		assert.throws(() => unwrapDek(ring(), wrapped, 1, "user-b"), UNWRAP);
		assert.throws(() => unwrapDek(ring(), wrapped, 2, "user-a"), UNWRAP);
		assert.throws(() => unwrapDek(ring(), wrapped, 3, "user-a"), UNWRAP);
		assert.throws(() => unwrapDek(ring(), flip(wrapped, 0), 1, "user-a"), UNWRAP); // version byte
		assert.throws(() => unwrapDek(ring(), flip(wrapped, 1), 1, "user-a"), UNWRAP); // nonce
		assert.throws(() => unwrapDek(ring(), flip(wrapped, 20), 1, "user-a"), UNWRAP); // ciphertext
		assert.throws(() => unwrapDek(ring(), flip(wrapped, wrapped.length - 1), 1, "user-a"), UNWRAP); // tag
		assert.throws(() => unwrapDek(ring(), wrapped.subarray(0, -1), 1, "user-a"), UNWRAP);
		const other = new KekRing(new Map([[1, randomBytes(32)]]), 1);
		assert.throws(() => unwrapDek(other, wrapped, 1, "user-a"), UNWRAP);
	});

	it("refuses a DEK of the wrong size or a missing user", () => {
		assert.throws(() => wrapDek(ring(), randomBytes(16), "u"), SecretCryptoError);
		assert.throws(() => wrapDek(ring(), createDek(), ""), SecretCryptoError);
	});
});

describe("secret encryption", () => {
	const dek = createDek();
	const key = "sk-test-0123456789abcdef-PLAINTEXT";

	it("round-trips, including unicode and empty secrets", () => {
		for (const text of [key, "ключ 🔑", ""]) {
			assert.equal(decryptSecret(dek, "user-a", "OPENAI_API_KEY", encryptSecret(dek, "user-a", "OPENAI_API_KEY", text)), text);
		}
	});

	it("never stores the plaintext and differs on every encryption", () => {
		const a = encryptSecret(dek, "user-a", "OPENAI_API_KEY", key);
		const b = encryptSecret(dek, "user-a", "OPENAI_API_KEY", key);
		assert.equal(a.nonce.length, 12);
		assert.equal(a.ciphertext[0], 0x01);
		assert.equal(a.ciphertext.length, 1 + Buffer.byteLength(key) + 16);
		for (const enc of [a, b]) {
			assert.ok(!enc.ciphertext.includes(Buffer.from(key)));
			assert.ok(!enc.ciphertext.toString("latin1").includes("sk-test"));
		}
		assert.notDeepEqual(a.nonce, b.nonce);
		assert.notDeepEqual(a.ciphertext, b.ciphertext);
	});

	it("fails on tampering, wrong user, wrong name or wrong DEK", () => {
		const enc = encryptSecret(dek, "user-a", "OPENAI_API_KEY", key);
		const dec = (userId: string, name: string, e = enc, d: Uint8Array = dek) => () => decryptSecret(d, userId, name, e);
		assert.throws(dec("user-b", "OPENAI_API_KEY"), DECRYPT);
		assert.throws(dec("user-a", "ANTHROPIC_API_KEY"), DECRYPT);
		assert.throws(dec("user-a", "OPENAI_API_KEY", enc, createDek()), DECRYPT);
		assert.throws(dec("user-a", "OPENAI_API_KEY", { ...enc, ciphertext: flip(enc.ciphertext, 0) }), DECRYPT);
		assert.throws(dec("user-a", "OPENAI_API_KEY", { ...enc, ciphertext: flip(enc.ciphertext, 3) }), DECRYPT);
		assert.throws(dec("user-a", "OPENAI_API_KEY", { ...enc, ciphertext: flip(enc.ciphertext, enc.ciphertext.length - 1) }), DECRYPT);
		assert.throws(dec("user-a", "OPENAI_API_KEY", { ...enc, nonce: flip(enc.nonce, 0) }), DECRYPT);
		assert.throws(dec("user-a", "OPENAI_API_KEY", { ...enc, nonce: enc.nonce.subarray(1) }), DECRYPT);
		assert.throws(dec("user-a", "OPENAI_API_KEY", { ...enc, ciphertext: enc.ciphertext.subarray(0, 5) }), DECRYPT);
	});

	it("length-prefixes the associated data so user and name cannot shift", () => {
		const enc = encryptSecret(dek, "ab", "c", key);
		assert.throws(() => decryptSecret(dek, "a", "bc", enc), DECRYPT);
		assert.throws(() => decryptSecret(dek, "abc", "", enc), SecretCryptoError);
	});

	it("never puts the secret in an error", () => {
		const enc = encryptSecret(dek, "user-a", "OPENAI_API_KEY", key);
		try {
			decryptSecret(createDek(), "user-a", "OPENAI_API_KEY", enc);
			assert.fail("decrypted with the wrong DEK");
		} catch (err) {
			assert.ok(!inspect(err).includes(key));
		}
	});
});

class MemoryDeks implements DekRepository {
	rows = new Map<string, StoredDek>();
	async listNotAt(active: number) {
		return [...this.rows.values()].filter((r) => r.kekVersion !== active).map((r) => ({ ...r }));
	}
	async replace(from: StoredDek, to: { kekVersion: number; wrappedDek: Uint8Array }) {
		const row = this.rows.get(from.userId);
		if (!row || row.kekVersion !== from.kekVersion || !Buffer.from(row.wrappedDek).equals(from.wrappedDek)) return false;
		this.rows.set(from.userId, { userId: from.userId, ...to });
		return true;
	}
}

describe("KEK rotation re-wrap", () => {
	it("moves every DEK to the active KEK and keeps secrets readable", async () => {
		const repo = new MemoryDeks();
		const secrets = new Map<string, ReturnType<typeof encryptSecret>>();
		for (const userId of ["user-a", "user-b", "user-c"]) {
			const dek = createDek();
			const w = wrapDek(ring(1), dek, userId);
			repo.rows.set(userId, { userId, kekVersion: w.kekVersion, wrappedDek: w.wrapped });
			secrets.set(userId, encryptSecret(dek, userId, "OPENAI_API_KEY", `key-of-${userId}`));
		}
		const result = await rewrapDeks(ring(2), repo);
		assert.deepEqual(result, { rewrapped: 3, conflicts: [], failed: [] });
		const v2Only = new KekRing(new Map([[2, k2]]), 2);
		for (const [userId, enc] of secrets) {
			const row = repo.rows.get(userId);
			assert.equal(row?.kekVersion, 2);
			const dek = unwrapDek(v2Only, row.wrappedDek, 2, userId);
			assert.equal(decryptSecret(dek, userId, "OPENAI_API_KEY", enc), `key-of-${userId}`);
		}
		assert.deepEqual(await rewrapDeks(ring(2), repo), { rewrapped: 0, conflicts: [], failed: [] });
	});

	it("reports rows it cannot unwrap and rows changed meanwhile", async () => {
		const repo = new MemoryDeks();
		const good = wrapDek(ring(1), createDek(), "user-a");
		repo.rows.set("user-a", { userId: "user-a", kekVersion: 1, wrappedDek: good.wrapped });
		repo.rows.set("user-b", { userId: "user-b", kekVersion: 1, wrappedDek: flip(good.wrapped, 20) });
		const racing: DekRepository = {
			listNotAt: (v) => repo.listNotAt(v),
			replace: async () => false,
		};
		assert.deepEqual(await rewrapDeks(ring(2), racing), { rewrapped: 0, conflicts: ["user-a"], failed: ["user-b"] });
		assert.equal(repo.rows.get("user-a")?.kekVersion, 1);
	});

	it("talks to pg with compare-and-set updates", async () => {
		const calls: { text: string; params?: unknown[] }[] = [];
		const wrapped = Buffer.from([1, 2, 3]);
		const client: QueryClient = {
			async query(text, params) {
				calls.push({ text, params });
				if (text.startsWith("SELECT")) return { rows: [{ user_id: "u", kek_version: 1, wrapped_dek: wrapped }], rowCount: 1 };
				return { rows: [], rowCount: 1 };
			},
		};
		const repo = pgDekRepository(client);
		assert.deepEqual(await repo.listNotAt(2), [{ userId: "u", kekVersion: 1, wrappedDek: wrapped }]);
		assert.deepEqual(calls[0]?.params, [2]);
		assert.equal(await repo.replace({ userId: "u", kekVersion: 1, wrappedDek: wrapped }, { kekVersion: 2, wrappedDek: Buffer.from([9]) }), true);
		assert.match(calls[1]?.text ?? "", /WHERE user_id = \$3 AND kek_version = \$4 AND wrapped_dek = \$5/);
		assert.deepEqual(calls[1]?.params, [2, Buffer.from([9]), "u", 1, wrapped]);
	});
});
