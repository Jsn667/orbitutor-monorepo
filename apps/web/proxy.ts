import { NextResponse, type NextRequest } from "next/server";
import { pageCsp } from "@orbitutor/server/server/page-csp.ts";
import { unservedApiRefusal } from "./server/api-routes.ts";
import { hostedRouteRefusal } from "./server/capabilities.ts";
import { noLoginEnabled, noLoginHostRefusal } from "./server/no-login.ts";
import { ensureOwnership, withOwnerHeaders } from "./server/ownership.ts";
import { pageUnavailableResponse } from "./server/page-unavailable.ts";
import { hasSessionCookie, hostedCsrfRefusal } from "./server/request-guards.ts";

const NO_STORE = { "Cache-Control": "no-store" };

function isApi(pathname: string): boolean {
	return pathname === "/api" || pathname.startsWith("/api/");
}

/** Public: Better Auth's own routes and the health check. */
const PUBLIC_API = ["/api/auth/", "/api/healthz"];
const SIGN_IN = "/sign-in";

/** The web app's proxy: capability gating of the out-of-scope parts of
 * mounted routes (WS7), 404 for an /api path the app does not serve (out of
 * scope or unmounted: not there, signed in or not), the CSRF
 * gate on mutating /api (403), then an optimistic session-cookie check (API
 * 401, pages → /sign-in), then WS3's ownership hook (fly-replay). API
 * sessions are validated by withUser; pages are validated here against the
 * database so an expired or revoked session goes back to /sign-in.
 * No-login mode (server/no-login.ts): no cookie is needed, a Host other than
 * the app's is refused (403), and auth.ts resolves the staging user. */
export async function proxy(request: NextRequest): Promise<Response> {
	const { pathname } = request.nextUrl;
	const capability = hostedRouteRefusal(pathname, request.method);
	if (capability) return capability;
	const noLogin = noLoginEnabled();

	if (isApi(pathname)) {
		const unserved = unservedApiRefusal(pathname);
		if (unserved) return unserved;
		const csrf = hostedCsrfRefusal(request);
		if (csrf) return NextResponse.json({ error: csrf }, { status: 403, headers: NO_STORE });
		if (PUBLIC_API.some((p) => pathname === p || pathname.startsWith(p))) return NextResponse.next();
		if (noLogin) {
			const wrongHost = noLoginHostRefusal(request.headers);
			return wrongHost ? NextResponse.json({ error: wrongHost }, { status: 403, headers: NO_STORE }) : NextResponse.next();
		}
		if (!hasSessionCookie(request.headers)) return NextResponse.json({ error: "Sign-in required." }, { status: 401, headers: NO_STORE });
		// withUser validates the session and claims or replays (WS3) next to the data.
		return NextResponse.next();
	}

	if (noLogin) {
		const wrongHost = noLoginHostRefusal(request.headers);
		if (wrongHost) return new Response(wrongHost, { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE } });
	}
	if (pathname === SIGN_IN) return NextResponse.next();
	// Next's proxy adapter parses Location as an absolute URL (a relative one
	// throws "Invalid URL") and rewrites a same-host target to a relative one,
	// so the machine's own host never reaches the browser.
	const toSignIn = () => new Response(null, { status: 307, headers: { Location: new URL(SIGN_IN, request.nextUrl).toString(), ...NO_STORE } });
	if (!noLogin && !hasSessionCookie(request.headers)) return toSignIn();
	const { getSession } = await import("./server/auth.ts");
	const session = await getSession(request.headers);
	if (!session) return toSignIn();
	const page = NextResponse.next();
	// The policy of the shared Next config, plus this user's profile picture.
	page.headers.set("Content-Security-Policy", pageCsp(session.user.image));
	// Pages render on the user's owner machine. The ownership step runs here
	// (replay, or claim and load) because a page render cannot set a status:
	// a machine that cannot serve the user (owner busy after a replay, full,
	// draining) answers 503 + Retry-After, and a navigation gets a page that
	// retries by itself. The page's own ensureOwnership is then an in-memory
	// hit. This app runs proxy.ts in the server process (Node runtime, Fly),
	// so the lease and user-data registries on globalThis are the routes'.
	let ownership: Awaited<ReturnType<typeof ensureOwnership>>;
	try {
		ownership = await ensureOwnership(session.userId, request, { sessionId: session.sessionId });
	} catch (error) {
		// A failed load: the page's own step retries it and shows the error page.
		console.error("[proxy] page ownership step failed:", error);
		return page;
	}
	if (ownership.kind === "response") return pageUnavailableResponse(request, ownership.response);
	return withOwnerHeaders(page, ownership);
}

export const config = {
	// Must remain static literals. /api: keep /api itself covered; exempt only
	// the exact streamed document endpoint (not the documents subtree or other
	// plugin routes) and the upload routes (/api/uploads/*), which must not
	// have their bodies buffered by Proxy (docs/web-app/spikes/
	// ws03-fly-replay.md); both enforce their checks in the handler (withUser).
	// Pages: everything else except Next's assets and public/ files.
	matcher: [
		"/api",
		"/api/((?!plugins/[^/]+/documents/markdown/?$|uploads/).*)",
		"/((?!api/|api$|_next/|favicon\\.ico$|fonts/|worklets/|siwc/|plugin-loader\\.js$).*)",
	],
};
