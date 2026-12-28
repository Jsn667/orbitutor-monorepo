/**
 * Small checks for the parser (ADR 0005, section 9). A check gives nothing for
 * a good value and throws a `SyncRefusal` for a bad one. The error has a code
 * and no text of the record.
 */
import { SYNC_LIMITS } from "./limits.ts";
import { SyncRefusal, type RefusalCode } from "./types.ts";

export type Check = (value: unknown) => void;
export type Json = Record<string, unknown>;

export function refuse(code: RefusalCode): never {
	throw new SyncRefusal(code);
}
export const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

const when =
	(test: (value: unknown) => boolean, code: RefusalCode = "shape"): Check =>
	(value) => {
		if (!test(value)) refuse(code);
	};
export const text = when((value) => typeof value === "string");
export const flag = when((value) => typeof value === "boolean");
export const number = when((value) => typeof value === "number" && Number.isFinite(value));
export const object = when(isObject);
export const json: Check = () => {}; // `checkJson` sees each value of the record one time
export const oneOf = (...values: readonly unknown[]) => when((value) => values.includes(value));
export const idForm = (test: (value: unknown) => boolean) => when(test, "id");
export const shortText = (max: number) => when((value) => typeof value === "string" && value.length <= max, "too-large");
/** A time in milliseconds, up to the year 9999. */
export const time = when((value) => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= SYNC_LIMITS.lastTime, "time");
const TIME_TEXT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
/**
 * A time as text, only in the form of `toISOString`: "2026-12-27T10:00:00.000Z".
 * `Date.parse` also takes words and local times, and two devices can read these differently.
 */
export const isTimeText = (value: unknown): value is string => {
	if (typeof value !== "string" || !TIME_TEXT.test(value)) return false;
	const at = Date.parse(value);
	return at >= 0 && new Date(at).toISOString() === value;
};
export const timeText = when(isTimeText, "time");

export const list =
	(item: Check, max = Number.POSITIVE_INFINITY): Check =>
	(value) => {
		if (!Array.isArray(value)) refuse("shape");
		if (value.length > max) refuse("too-many");
		for (const entry of value) item(entry);
	};

/** An object with these fields. A field with "?" can be missing. An unknown field refuses the record. */
export function fields(shape: Record<string, Check>, others: "refuse" | "allow" = "refuse"): Check {
	const known = new Map(Object.entries(shape).map(([name, check]) => (name.endsWith("?") ? [name.slice(0, -1), { check, must: false }] : [name, { check, must: true }])));
	return (value) => {
		if (!isObject(value)) refuse("shape");
		if (others === "refuse") for (const name of Object.keys(value)) if (!known.has(name)) refuse("field");
		for (const [name, { check, must }] of known) {
			if (Object.hasOwn(value, name) && value[name] !== undefined) check(value[name]);
			else if (must) refuse("shape");
		}
	};
}

/** Selects the check by one field, for example the role or the type of a block. */
export const byField =
	(name: string, checks: ReadonlyMap<unknown, Check>, code: RefusalCode): Check =>
	(value) => {
		if (!isObject(value)) refuse("shape");
		(checks.get(value[name]) ?? (() => refuse(code)))(value);
	};

/**
 * The depth, the texts and the number of values of any JSON value. It uses no
 * recursion, so a deep value cannot stop the app. It keeps only one entry for
 * each level, so a long list needs no more memory.
 */
export function checkJson(value: unknown, maxText: number = SYNC_LIMITS.textChars): void {
	const open: { item: Json | unknown[]; names: string[] | null; next: number }[] = [];
	let count = 0;
	const see = (item: unknown): void => {
		if (++count > SYNC_LIMITS.jsonValues) refuse("too-many");
		if (typeof item === "string" && item.length > maxText) refuse("too-large");
		if (typeof item === "number" && !Number.isFinite(item)) refuse("shape");
		if (typeof item !== "object" || item === null) return;
		if (open.length >= SYNC_LIMITS.jsonDepth) refuse("too-deep");
		open.push({ item: item as Json | unknown[], names: Array.isArray(item) ? null : Object.keys(item), next: 0 });
	};
	see(value);
	for (let level = open.at(-1); level; level = open.at(-1)) {
		const { item, names } = level;
		const at = level.next++;
		if (at >= (names ?? (item as unknown[])).length) open.pop();
		else if (!names) see((item as unknown[])[at]);
		else {
			if (names[at]!.length > maxText) refuse("too-large");
			see((item as Json)[names[at]!]);
		}
	}
}
