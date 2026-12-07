/**
 * Server components in hosted mode (WS14). Pages and the root layout read the
 * signed-in user's stores, which only resolve inside `runAsUser` with the
 * user's data loaded on this machine.
 *
 *  - `withPageUser(read)`: desktop runs `read()` as before. Hosted: the
 *    session (no session ⇒ redirect to /sign-in), then `ensureOwnership`
 *    (proxy.ts has already replayed, or claimed and loaded, or answered 503),
 *    then `read()` as that user.
 *  - `optionalPageUser()`: the same context, or null without a session, for
 *    the root layout, which also wraps /sign-in.
 *
 * Both are memoized per render pass (React `cache`), so the layout and the
 * page share one session lookup and one ownership step.
 */
import { cache } from "react";
import { isHosted } from "./mode.ts";
import { ensureOwnership } from "./ownership.ts";
import { runAsUser, type UserContext } from "./user-context.ts";

/** The page request's validated session (null without one), once per render. */
const pageSession = cache(async () => {
	const [{ headers }, { getSession }] = await Promise.all([import("next/headers"), import("./auth.ts")]);
	const requestHeaders = await headers();
	return { session: await getSession(requestHeaders), headers: requestHeaders };
});

/** The page request's user context, or null when there is no valid session.
 * proxy.ts has already run the ownership step and answered 503 + Retry-After
 * when this machine cannot serve the user, so this is normally an in-memory
 * hit; it still throws if the lease was lost in between (error boundary). */
const pageUser = cache(async (): Promise<UserContext | null> => {
	const { session, headers: requestHeaders } = await pageSession();
	if (!session) return null;
	// ensureOwnership reads only the replay headers off the request.
	const request = new Request("http://localhost/", { headers: new Headers(requestHeaders) });
	const ownership = await ensureOwnership(session.userId, request, { sessionId: session.sessionId });
	if (ownership.kind === "response") throw new Error(`This server cannot serve the user right now (${ownership.response.status})`);
	return { userId: session.userId, sessionId: session.sessionId, epoch: ownership.epoch };
});

/** The signed-in user's display fields (name, email, image) for the hosted
 * UI (apps/desktop/components/hosted/hosted-context.tsx), or undefined. */
export async function hostedSessionUser(): Promise<{ name: string | null; email: string | null; image: string | null } | undefined> {
	if (!isHosted()) return undefined;
	const { session } = await pageSession();
	if (!session) return undefined;
	const text = (value: string | null | undefined) => (typeof value === "string" && value.trim() ? value : null);
	return { name: text(session.user.name), email: text(session.user.email), image: text(session.user.image) };
}

/** Hosted: the signed-in user's context, or null. Desktop: null. */
export async function optionalPageUser(): Promise<UserContext | null> {
	return isHosted() ? pageUser() : null;
}

/** Run a page's data reads as the signed-in user (hosted), or directly
 * (desktop). Hosted without a session redirects to /sign-in. */
export async function withPageUser<T>(read: () => T | Promise<T>): Promise<T> {
	if (!isHosted()) return read();
	const ctx = await pageUser();
	if (!ctx) {
		const [{ redirect }, { SIGN_IN_PATH }] = await Promise.all([import("next/navigation"), import("./auth.ts")]);
		return redirect(SIGN_IN_PATH);
	}
	return runAsUser(ctx, read);
}
