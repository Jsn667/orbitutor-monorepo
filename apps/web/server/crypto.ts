/**
 * Envelope encryption for per-user secrets in hosted mode (WS4, PLAN.md).
 *
 * - Each user has a 32-byte data key (DEK). It is stored wrapped by a key
 *   encryption key (KEK) from the environment: `ORBITUTOR_KEK_V<n>` (base64
 *   of exactly 32 bytes), the active one named by `ORBITUTOR_KEK_ACTIVE=<n>`.
 *   The wrapped DEK goes to `user_deks(wrapped_dek, kek_version)`.
 * - Each secret is encrypted with the user's DEK and stored in
 *   `user_secrets(ciphertext, nonce)`.
 *
 * Both layers use AES-256-GCM with a fresh 12-byte random nonce and a 16-byte
 * tag. The associated data binds a wrapped DEK to its user and KEK version,
 * and a secret to its user and name, so a row copied to another user, name
 * or version fails to decrypt. Fields in the associated data are
 * length-prefixed so no two (user, name) pairs share an encoding.
 *
 * Every function is pure: the KEK ring is passed in (`loadKekRing` builds it
 * from the environment), so tests need no env. Nothing here logs, and
 * decryption errors are generic so they never say which part was wrong or
 * echo key material.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
/** First byte of every wrapped DEK and secret ciphertext: format v1. */
const FORMAT_V1 = 0x01;
const MAX_KEK_VERSION = 2_147_483_647; // fits the Postgres `int` column
const KEK_ENV = /^ORBITUTOR_KEK_V(.+)$/;
const KEK_ACTIVE_ENV = "ORBITUTOR_KEK_ACTIVE";
/** Canonical base64 of exactly 32 bytes (43 symbols + one pad). */
const BASE64_32 = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const VERSION = /^[1-9][0-9]*$/;

const DECRYPT_FAILED = "secret could not be decrypted";
const UNWRAP_FAILED = "data key could not be unwrapped";

/** Thrown by every function in this module; the message never holds key or secret bytes. */
export class SecretCryptoError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SecretCryptoError";
	}
}

/** The KEKs by version. Keys live in a private field so logging the ring shows no key bytes. */
export class KekRing {
	readonly active: number;
	readonly #keys: Map<number, Buffer>;

	constructor(keys: ReadonlyMap<number, Uint8Array>, active: number) {
		const copy = new Map<number, Buffer>();
		for (const [version, key] of keys) {
			if (!isKekVersion(version)) throw new SecretCryptoError("KEK version must be a positive integer");
			if (key.length !== KEY_BYTES) throw new SecretCryptoError(`KEK version ${version} must be exactly 32 bytes`);
			copy.set(version, Buffer.from(key));
		}
		if (!copy.has(active)) throw new SecretCryptoError(`active KEK version ${active} is not configured`);
		this.#keys = copy;
		this.active = active;
	}

	/** The configured versions, ascending. */
	get versions(): number[] {
		return [...this.#keys.keys()].sort((a, b) => a - b);
	}

	/** Internal: the key for `version`, or undefined. Callers must not keep or log it. */
	key(version: number): Buffer | undefined {
		return this.#keys.get(version);
	}

	/** Overwrite every key with zeros (for shutdown and tests). The ring is unusable afterwards. */
	destroy(): void {
		for (const key of this.#keys.values()) key.fill(0);
		this.#keys.clear();
	}
}

function isKekVersion(v: number): boolean {
	return Number.isInteger(v) && v >= 1 && v <= MAX_KEK_VERSION;
}

function parseVersion(text: string, what: string): number {
	const n = VERSION.test(text) ? Number(text) : Number.NaN;
	if (!isKekVersion(n)) throw new SecretCryptoError(`${what} must be a positive integer version`);
	return n;
}

/**
 * Build the KEK ring from `ORBITUTOR_KEK_V<n>` and `ORBITUTOR_KEK_ACTIVE`.
 * Throws if the active version is missing or unset, a version suffix is not a
 * canonical positive integer, or a key is not canonical base64 of exactly 32
 * bytes. Messages name the variable, never its value.
 */
export function loadKekRing(env: Readonly<Record<string, string | undefined>>): KekRing {
	const keys = new Map<number, Buffer>();
	try {
		for (const [name, value] of Object.entries(env)) {
			const match = KEK_ENV.exec(name);
			if (!match || value === undefined) continue;
			const version = parseVersion(match[1] ?? "", name);
			if (!BASE64_32.test(value)) throw new SecretCryptoError(`${name} must be base64 of exactly 32 bytes`);
			keys.set(version, Buffer.from(value, "base64"));
		}
		const activeText = env[KEK_ACTIVE_ENV];
		if (activeText === undefined || activeText === "") throw new SecretCryptoError(`${KEK_ACTIVE_ENV} is not set`);
		const active = parseVersion(activeText, KEK_ACTIVE_ENV);
		if (!keys.has(active)) throw new SecretCryptoError(`ORBITUTOR_KEK_V${active} is not set (named by ${KEK_ACTIVE_ENV})`);
		return new KekRing(keys, active);
	} finally {
		for (const key of keys.values()) key.fill(0); // KekRing holds its own copies
	}
}

/** Overwrite a buffer with zeros. Use on DEKs and plaintext buffers once done. */
export function zeroize(buf: Uint8Array): void {
	buf.fill(0);
}

/** A fresh random 32-byte DEK. The caller zeroes it when done. */
export function createDek(): Buffer {
	return randomBytes(KEY_BYTES);
}

function requireText(value: string, what: string): void {
	if (typeof value !== "string" || value.length === 0) throw new SecretCryptoError(`${what} is required`);
}

/** 4-byte big-endian length, then the UTF-8 bytes. */
function lengthPrefixed(text: string): Buffer {
	const bytes = Buffer.from(text, "utf8");
	const len = Buffer.alloc(4);
	len.writeUInt32BE(bytes.length);
	return Buffer.concat([len, bytes]);
}

function dekAad(userId: string, kekVersion: number): Buffer {
	const version = Buffer.alloc(4);
	version.writeUInt32BE(kekVersion);
	return Buffer.concat([Buffer.of(FORMAT_V1), lengthPrefixed(userId), version]);
}

function secretAad(userId: string, name: string): Buffer {
	return Buffer.concat([Buffer.of(FORMAT_V1), lengthPrefixed(userId), lengthPrefixed(name)]);
}

function seal(key: Uint8Array, nonce: Buffer, aad: Buffer, plaintext: Uint8Array): { body: Buffer; tag: Buffer } {
	const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
	cipher.setAAD(aad);
	const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
	return { body, tag: cipher.getAuthTag() };
}

/** Returns the plaintext, or undefined if authentication fails. */
function open(key: Uint8Array, nonce: Uint8Array, aad: Buffer, body: Uint8Array, tag: Uint8Array): Buffer | undefined {
	try {
		const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
		decipher.setAAD(aad);
		decipher.setAuthTag(tag);
		const first = decipher.update(body);
		try {
			return Buffer.concat([first, decipher.final()]);
		} finally {
			first.fill(0);
		}
	} catch {
		return undefined;
	}
}

export type WrappedDek = {
	/** The KEK version that wrapped it (`user_deks.kek_version`). */
	kekVersion: number;
	/** `0x01 || nonce(12) || ciphertext(32) || tag(16)` (`user_deks.wrapped_dek`). */
	wrapped: Buffer;
};

/** Wrap `dek` for `userId` with the ring's active KEK. */
export function wrapDek(ring: KekRing, dek: Uint8Array, userId: string): WrappedDek {
	requireText(userId, "user id");
	if (dek.length !== KEY_BYTES) throw new SecretCryptoError("data key must be exactly 32 bytes");
	const kekVersion = ring.active;
	const kek = ring.key(kekVersion);
	if (!kek) throw new SecretCryptoError("active KEK is not available");
	const nonce = randomBytes(NONCE_BYTES);
	const { body, tag } = seal(kek, nonce, dekAad(userId, kekVersion), dek);
	return { kekVersion, wrapped: Buffer.concat([Buffer.of(FORMAT_V1), nonce, body, tag]) };
}

/** Unwrap a DEK stored for `userId` under `kekVersion`. The caller zeroes the result when done. */
export function unwrapDek(ring: KekRing, wrapped: Uint8Array, kekVersion: number, userId: string): Buffer {
	requireText(userId, "user id");
	const kek = isKekVersion(kekVersion) ? ring.key(kekVersion) : undefined;
	if (!kek || wrapped.length !== 1 + NONCE_BYTES + KEY_BYTES + TAG_BYTES || wrapped[0] !== FORMAT_V1) {
		throw new SecretCryptoError(UNWRAP_FAILED);
	}
	const nonce = wrapped.subarray(1, 1 + NONCE_BYTES);
	const body = wrapped.subarray(1 + NONCE_BYTES, 1 + NONCE_BYTES + KEY_BYTES);
	const tag = wrapped.subarray(1 + NONCE_BYTES + KEY_BYTES);
	const dek = open(kek, nonce, dekAad(userId, kekVersion), body, tag);
	if (!dek || dek.length !== KEY_BYTES) throw new SecretCryptoError(UNWRAP_FAILED);
	return dek;
}

export type EncryptedSecret = {
	/** `0x01 || ciphertext || tag(16)` (`user_secrets.ciphertext`). */
	ciphertext: Buffer;
	/** The 12-byte random nonce (`user_secrets.nonce`). */
	nonce: Buffer;
};

/** Encrypt the secret `name` of `userId` with that user's DEK. */
export function encryptSecret(dek: Uint8Array, userId: string, name: string, plaintext: string): EncryptedSecret {
	requireText(userId, "user id");
	requireText(name, "secret name");
	if (dek.length !== KEY_BYTES) throw new SecretCryptoError("data key must be exactly 32 bytes");
	if (typeof plaintext !== "string") throw new SecretCryptoError("secret must be a string");
	const nonce = randomBytes(NONCE_BYTES);
	const bytes = Buffer.from(plaintext, "utf8");
	try {
		const { body, tag } = seal(dek, nonce, secretAad(userId, name), bytes);
		return { ciphertext: Buffer.concat([Buffer.of(FORMAT_V1), body, tag]), nonce };
	} finally {
		bytes.fill(0);
	}
}

/** Decrypt the secret `name` of `userId`. Any mismatch or tampering throws "secret could not be decrypted". */
export function decryptSecret(
	dek: Uint8Array,
	userId: string,
	name: string,
	secret: { ciphertext: Uint8Array; nonce: Uint8Array },
): string {
	requireText(userId, "user id");
	requireText(name, "secret name");
	const { ciphertext, nonce } = secret;
	if (
		dek.length !== KEY_BYTES ||
		nonce.length !== NONCE_BYTES ||
		ciphertext.length < 1 + TAG_BYTES ||
		ciphertext[0] !== FORMAT_V1
	) {
		throw new SecretCryptoError(DECRYPT_FAILED);
	}
	const body = ciphertext.subarray(1, ciphertext.length - TAG_BYTES);
	const tag = ciphertext.subarray(ciphertext.length - TAG_BYTES);
	const bytes = open(dek, nonce, secretAad(userId, name), body, tag);
	if (!bytes) throw new SecretCryptoError(DECRYPT_FAILED);
	try {
		return bytes.toString("utf8");
	} finally {
		bytes.fill(0);
	}
}
