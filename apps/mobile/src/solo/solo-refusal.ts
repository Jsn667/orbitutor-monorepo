/** Why this phone refuses a request. src/lib/user-error.ts has the message of each. */
export type SoloCode =
	| "signIn"
	| "network"
	| "limit"
	| "notAllowed"
	| "unavailable"
	| "noModel"
	| "keyMissing"
	| "modelGone"
	| "store"
	| "full"
	| "newer"
	| "save"
	| "study"
	| "notYet";

export class SoloRefusal extends Error {
	constructor(
		readonly code: SoloCode,
		cause?: unknown,
	) {
		super(`solo:${code}`, { cause });
		this.name = "SoloRefusal";
	}
}
