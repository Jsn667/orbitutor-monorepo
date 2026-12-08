/**
 * Post-sign-in redirect targets (`callbackURL`, `errorCallbackURL`,
 * `newUserCallbackURL`) must be same-origin relative paths. Better Auth
 * already checks them against trustedOrigins; this is stricter: no absolute
 * URL at all, no scheme-relative `//host`, no `/\host` (browsers treat `\`
 * as `/`), no encoded separators, no control characters.
 */
const PARSE_BASE = "https://callback.invalid";

export function isSafeCallbackPath(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;
	if (!value.startsWith("/")) return false;
	if (value.startsWith("//")) return false;
	if (value.includes("\\")) return false;
	if (/[\u0000-\u001f\u007f-\u009f\s]/.test(value)) return false;
	if (/%(2f|5c|00)/i.test(value)) return false;
	try {
		return new URL(value, PARSE_BASE).origin === PARSE_BASE;
	} catch {
		return false;
	}
}

/** The redirect fields Better Auth reads from a sign-in body or query. */
export const CALLBACK_FIELDS = ["callbackURL", "errorCallbackURL", "newUserCallbackURL", "redirectTo"] as const;

/** The first unsafe redirect field in `input`, or undefined when all are safe or absent. */
export function unsafeCallbackField(input: Record<string, unknown> | undefined | null): string | undefined {
	if (!input) return undefined;
	for (const field of CALLBACK_FIELDS) {
		const v = input[field];
		if (v !== undefined && v !== null && !isSafeCallbackPath(v)) return field;
	}
	return undefined;
}
