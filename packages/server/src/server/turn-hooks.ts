/**
 * Turn hooks (HOOKS.md, group 5): what an app adds around a chat turn, and
 * the refusal of new work while its server drains.
 *
 * Defaults (the desktop): nothing runs before a turn, the turn stream
 * closes at settle, and new work is never refused.
 */
import { hook } from "../lib/hook.ts";

export interface TurnHooks {
	/** Runs for a text or thinking input after the admission gates, before
	 *  the turn starts (for example: copy the uploads the text references to
	 *  where the file tools read). Absent: nothing runs (no extra await). */
	beforeInput?(text: string): Promise<void>;
	/** Bound at turn start. When it returns a function, the turn stream holds
	 *  its last frames until that promise resolves (a confirmed flush);
	 *  undefined closes the stream at settle. */
	confirmDurable(): (() => Promise<void>) | undefined;
}

export const desktopTurnHooks: TurnHooks = {
	confirmDurable: () => undefined,
};

const turnHooks = hook<TurnHooks>("turn-hooks", desktopTurnHooks);

/** Install (or with `undefined` remove) the app's turn hooks. */
export function configureTurnHooks(value: TurnHooks | undefined): void {
	turnHooks.set(value);
}

/** The installed turn hooks (see TurnHooks). */
export function currentTurnHooks(): TurnHooks {
	return turnHooks.get();
}

const drain = hook<() => Response | null>("drain-refusal", () => null);

/** Install (or with `undefined` remove) the refusal of new work: the routes
 * that start turns, side chats, imports and extractions answer it instead
 * (for example a 503 with Retry-After while the server drains). */
export function configureDrainRefusal(refusal: (() => Response | null) | undefined): void {
	drain.set(refusal);
}

/** The installed refusal of new work, or null (the default: never). */
export function drainRefusal(): Response | null {
	return drain.get()();
}
