import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The signed-in user of the current request (spike WS20). After the
 * restructure this is apps/web's user-context.ts + with-user.ts (Better
 * Auth session, ownership, runAsUser). Anchored on globalThis: proxy,
 * instrumentation and route bundles may each hold a copy of this module.
 */
export const USER_COOKIE = "orbitutor_spike_user";
const KEY = Symbol.for("orbitutor.web.userContext");
const g = globalThis as unknown as { [KEY]?: AsyncLocalStorage<string> };
const storage = (g[KEY] ??= new AsyncLocalStorage<string>());

export function requireUserId(): string {
	const id = storage.getStore();
	if (!id) throw new Error("No user context");
	return id;
}

export function runAsUser<T>(userId: string, fn: () => T): T {
	return storage.run(userId, fn);
}

/** Spike stand-in for the session lookup: the cookie names the user. */
export function userFromCookieHeader(header: string | null): string | undefined {
	const value = header?.split(/;\s*/).find((c) => c.startsWith(`${USER_COOKIE}=`))?.slice(USER_COOKIE.length + 1);
	return value && /^[a-z0-9-]{1,40}$/.test(value) ? value : undefined;
}

type Handler<C> = (request: Request, ctx: C) => Response | Promise<Response>;

/** Wraps a shared handler: 401 without a user, else runs it as that user. */
export function withUser<C>(handler: Handler<C>): Handler<C> {
	return (request, ctx) => {
		const userId = userFromCookieHeader(request.headers.get("cookie"));
		if (!userId) return Response.json({ error: "Sign-in required." }, { status: 401, headers: { "Cache-Control": "no-store" } });
		return runAsUser(userId, () => handler(request, ctx));
	};
}
