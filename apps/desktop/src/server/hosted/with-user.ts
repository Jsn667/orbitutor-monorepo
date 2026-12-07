/**
 * `withUser(handler)`: every `app/api/**` route handler is wrapped with it.
 *
 * Desktop (`ORBITUTOR_HOSTED` unset): a pass-through. The handler runs with
 * the same arguments and its result is returned untouched.
 *
 * Hosted: CSRF check on mutating methods (403) → session row validated (401
 * when missing, forged, expired or revoked) → `ensureOwnership` (WS3's lease;
 * may answer instead, e.g. fly-replay) → `ensureUserData` → the handler runs
 * inside `runAsUser` → mutating methods await `flush()` before the response
 * is returned. Auth code is imported lazily so the desktop never loads it.
 */
import { isHosted } from "./mode.ts";
import { ensureOwnership } from "./ownership.ts";
import { hostedCsrfRefusal, isMutatingMethod } from "./request-guards.ts";
import { runAsUser, type RouteHandler } from "./user-context.ts";
import { ensureUserData } from "./user-data.ts";

const NO_STORE = { "Cache-Control": "no-store" };

function jsonError(status: number, error: string): Response {
	return Response.json({ error }, { status, headers: NO_STORE });
}

export const UNAUTHORIZED_MESSAGE = "Sign-in required.";

/** Any route handler shape: `()`, `(request)`, `(request, context)`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRouteHandler = (...args: any[]) => Response | Promise<Response>;

/** Wrap a route handler so, in hosted mode, it runs as the signed-in user.
 * The wrapper has the handler's own type, so route signatures (and Next's
 * route type checks) are unchanged. */
export function withUser<H extends AnyRouteHandler>(handler: H): H {
	const wrapped = (request: Request, context: unknown) => (isHosted() ? runHosted(handler as RouteHandler<unknown>, request, context) : handler(request, context));
	return wrapped as unknown as H;
}

function withCookies(response: Response, setCookies: string[]): Response {
	if (setCookies.length === 0) return response;
	try {
		for (const cookie of setCookies) response.headers.append("set-cookie", cookie);
		return response;
	} catch {
		// Immutable headers (e.g. Response.redirect): copy into a new response.
		const copy = new Response(response.body, response);
		for (const cookie of setCookies) copy.headers.append("set-cookie", cookie);
		return copy;
	}
}

async function runHosted<C>(handler: RouteHandler<C>, request: Request, context: C): Promise<Response> {
	const csrf = hostedCsrfRefusal(request);
	if (csrf) return jsonError(403, csrf);

	const { getSession } = await import("./auth.ts");
	let session: Awaited<ReturnType<typeof getSession>>;
	try {
		session = await getSession(request.headers);
	} catch (error) {
		console.error("[auth] Session check failed:", error);
		return jsonError(503, "Service unavailable.");
	}
	if (!session) return jsonError(401, UNAUTHORIZED_MESSAGE);

	const ownership = await ensureOwnership(session.userId);
	if (!ownership.ok) return ownership.response;

	let data: Awaited<ReturnType<typeof ensureUserData>>;
	try {
		data = await ensureUserData(session.userId);
	} catch (error) {
		console.error("[hosted] Loading user data failed:", error);
		return jsonError(503, "Service unavailable.");
	}

	const mutating = isMutatingMethod(request.method);
	const ctx = { userId: session.userId, sessionId: session.sessionId, epoch: ownership.epoch };
	let response: Response;
	try {
		response = await runAsUser(ctx, () => handler(request, context));
	} catch (error) {
		// Writes queued before the failure still go out; the handler's error wins.
		if (mutating) await data.flush().catch(() => undefined);
		throw error;
	}
	if (mutating) {
		try {
			await data.flush();
		} catch (error) {
			console.error("[hosted] Flushing user data failed:", error);
			return jsonError(503, "Service unavailable.");
		}
	}
	return withCookies(response, session.setCookies);
}
