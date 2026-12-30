/**
 * The first look at a body from another device (ADR 0005, section 9): its depth
 * and the number of its values, before `JSON.parse` makes objects of it.
 */
import { SYNC_LIMITS, SyncRefusal } from "@orbitutor/core/sync/index";

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const [OPEN_LIST, CLOSE_LIST, OPEN_OBJECT, CLOSE_OBJECT] = [0x5b, 0x5d, 0x7b, 0x7d];

/** A body can have a few levels more than one lesson in it. */
const DEPTH = SYNC_LIMITS.jsonDepth + 5;

/** Parses the body, or throws `SyncRefusal`. */
export function parseJsonBody(bytes: Uint8Array): unknown {
	let depth = 0;
	let values = 1;
	let isText = false;
	for (let at = 0; at < bytes.length; at++) {
		const byte = bytes[at];
		if (isText) {
			if (byte === BACKSLASH) at++;
			else if (byte === QUOTE) isText = false;
		} else if (byte === QUOTE) isText = true;
		else if (byte === OPEN_LIST || byte === OPEN_OBJECT) {
			if (++depth > DEPTH) throw new SyncRefusal("too-deep");
			values++;
		} else if (byte === CLOSE_LIST || byte === CLOSE_OBJECT) depth--;
		else if (byte === COMMA) values++;
		if (values > SYNC_LIMITS.jsonValues) throw new SyncRefusal("too-many");
	}
	try {
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
	} catch {
		throw new SyncRefusal("shape");
	}
}
