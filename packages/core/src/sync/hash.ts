/**
 * The hashes of the sync (ADR 0005). Two devices get the same hash for the
 * same data. The order of the fields in a record does not matter.
 *
 * It uses `@noble/hashes`, because this code also runs in the phone engine
 * (Hermes), which has no `node:crypto`.
 */
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";

/** SHA-256 of a text, as 64 hex characters. */
export function sha256Hex(text: string): string {
	return bytesToHex(sha256(utf8ToBytes(text)));
}

/**
 * JSON with sorted fields and no spaces. A field with the value `undefined` is
 * left out, as in JSON.stringify. Thus a record has the same text before and
 * after a save.
 */
export function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	const record = value as Record<string, unknown>;
	const fields = Object.keys(record)
		.filter((key) => record[key] !== undefined)
		.sort()
		.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
	return `{${fields.join(",")}}`;
}

export const hashOf = (value: unknown): string => sha256Hex(canonicalJson(value));

/** The hash of a set of texts. The order and the doubles do not matter. */
export const hashOfSet = (items: Iterable<string>): string => hashOf([...new Set(items)].sort());

/** A deep copy of a JSON value. The phone engine (Hermes) has no `structuredClone`. */
export const copyJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
