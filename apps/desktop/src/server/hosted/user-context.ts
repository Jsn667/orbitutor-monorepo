/**
 * The per-request user context of hosted mode. One AsyncLocalStorage, anchored
 * on globalThis like src/agent/background-capture.ts, because Next compiles
 * route modules separately and each would otherwise get its own instance.
 *
 * `withUser(handler)` (session → lease → ensureUserData → runAsUser → flush)
 * is WS1's to implement; this file only fixes its signature.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export interface UserContext {
	userId: string;
	sessionId: string;
	/** The user's lease epoch (WS3): writes from a stale epoch are refused. */
	epoch: number;
}

const contextGlobal = globalThis as typeof globalThis & { __lhHostedUserContext?: AsyncLocalStorage<UserContext> };
const storage = contextGlobal.__lhHostedUserContext ??= new AsyncLocalStorage<UserContext>();

/** Run `fn` (and everything it awaits or schedules) as `ctx`'s user. */
export function runAsUser<T>(ctx: UserContext, fn: () => T): T {
	return storage.run(Object.freeze({ ...ctx }), fn);
}

/** The current user, or undefined outside any `runAsUser`. */
export function currentUser(): UserContext | undefined {
	return storage.getStore();
}

/** The current user. Throws when there is none: hosted access fails closed. */
export function requireUser(): UserContext {
	const ctx = storage.getStore();
	if (!ctx) throw new Error("No user context: hosted access requires a signed-in user");
	return ctx;
}

/** A Next route handler (`(request, context) => Response`). */
export type RouteHandler<C = unknown> = (request: Request, context: C) => Response | Promise<Response>;

/** Wrap a route handler so it runs as the signed-in user. WS1 implements it. */
export function withUser<C = unknown>(handler: RouteHandler<C>): RouteHandler<C> {
	void handler;
	return () => {
		throw new Error("withUser is not implemented yet (WS1)");
	};
}
