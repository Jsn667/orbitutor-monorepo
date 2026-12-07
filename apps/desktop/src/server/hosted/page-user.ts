/**
 * Server components in hosted mode (WS14). Pages and the root layout read the
 * signed-in user's stores, which only resolve inside `runAsUser` with the
 * user's data loaded on this machine.
 *
 *  - `withPageUser(read)`: desktop runs `read()` as before. Hosted: the
 *    session (no session ⇒ redirect to /sign-in), then `ensureOwnership`
 *    (claims the lease and loads the data; proxy.ts has already replayed a
 *    request whose user another machine owns), then `read()` as that user.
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

/** The page request's user context, or null when there is no valid session.
 * Throws when this machine cannot serve the user (another owner after the
 * proxy's replay, a full machine, a drain): the page's error boundary shows. */
const pageUser = cache(async (): Promise<UserContext | null> => {
	const [{ headers }, { getSession }] = await Promise.all([import("next/headers"), import("./auth.ts")]);
	const requestHeaders = await headers();
	const session = await getSession(requestHeaders);
	if (!session) return null;
	// ensureOwnership reads only the replay headers off the request.
	const request = new Request("http://localhost/", { headers: new Headers(requestHeaders) });
	const ownership = await ensureOwnership(session.userId, request, { sessionId: session.sessionId });
	if (ownership.kind === "response") throw new Error(`This server cannot serve the user right now (${ownership.response.status})`);
	return { userId: session.userId, sessionId: session.sessionId, epoch: ownership.epoch };
});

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
