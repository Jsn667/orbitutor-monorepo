import { NextResponse, type NextRequest } from "next/server";
import { apiRequestRefusal } from "@orbitutor/server/server/api-request-policy.ts";
import { hostedRouteRefusal } from "./src/server/hosted/capabilities.ts";
import { isHosted } from "./src/server/hosted/mode.ts";
import { ensureOwnership, withOwnerHeaders } from "./src/server/hosted/ownership.ts";
import { pageUnavailableResponse } from "./src/server/hosted/page-unavailable.ts";
import { hasSessionCookie, hostedCsrfRefusal } from "./src/server/hosted/request-guards.ts";

const NO_STORE = { "Cache-Control": "no-store" };

function isApi(pathname: string): boolean {
	return pathname === "/api" || pathname.startsWith("/api/");
}

/** Next's entry: hosted mode (the web app) or the desktop policy below. */
export function proxy(request: NextRequest): NextResponse | Response | Promise<Response> {
	return isHosted() ? hostedProxy(request, request.nextUrl.pathname) : desktopProxy(request);
}

/** Protects API methods, including SSE and spending/settings routes. The one
 * streamed document route enforces the identical all-method request policy
 * inside its handler, avoiding Next's silently truncated Proxy body clone.
 * No public callback or worker bypass: legitimate self-HTTP still needs the capability.
 * Page requests (matched for hosted mode only) pass straight through. */
export function desktopProxy(request: NextRequest): NextResponse {
	if (!isApi(request.nextUrl.pathname)) return NextResponse.next();
	const refusal = apiRequestRefusal(request);
	if (refusal) {
		return NextResponse.json(
			{ error: refusal },
			{ status: 403, headers: { "Cache-Control": "no-store" } },
		);
	}
	return NextResponse.next();
}

/** Public in hosted mode: Better Auth's own routes and the health check. */
const PUBLIC_API = ["/api/auth/", "/api/healthz"];
const SIGN_IN = "/sign-in";

/** Hosted mode (web app): capability gating (WS7), the CSRF gate on mutating
 * /api (403), then an optimistic session-cookie check (API 401, pages →
 * /sign-in), then WS3's ownership hook (fly-replay). API sessions are
 * validated by withUser; pages are validated here against the database so an
 * expired or revoked session goes back to /sign-in. */
async function hostedProxy(request: NextRequest, pathname: string): Promise<Response> {
	const capability = hostedRouteRefusal(pathname, request.method);
	if (capability) return capability;

	if (isApi(pathname)) {
		const csrf = hostedCsrfRefusal(request);
		if (csrf) return NextResponse.json({ error: csrf }, { status: 403, headers: NO_STORE });
		if (PUBLIC_API.some((p) => pathname === p || pathname.startsWith(p))) return NextResponse.next();
		if (!hasSessionCookie(request.headers)) return NextResponse.json({ error: "Sign-in required." }, { status: 401, headers: NO_STORE });
		// withUser validates the session and claims or replays (WS3) next to the data.
		return NextResponse.next();
	}

	if (pathname === SIGN_IN) return NextResponse.next();
	// Next's proxy adapter parses Location as an absolute URL (a relative one
	// throws "Invalid URL") and rewrites a same-host target to a relative one,
	// so the machine's own host never reaches the browser.
	const toSignIn = () => new Response(null, { status: 307, headers: { Location: new URL(SIGN_IN, request.nextUrl).toString(), ...NO_STORE } });
	if (!hasSessionCookie(request.headers)) return toSignIn();
	const { getSession } = await import("./src/server/hosted/auth.ts");
	const session = await getSession(request.headers);
	if (!session) return toSignIn();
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
		return NextResponse.next();
	}
	if (ownership.kind === "response") return pageUnavailableResponse(request, ownership.response);
	return withOwnerHeaders(NextResponse.next(), ownership);
}

export const config = {
	// Must remain static literals. /api: keep /api itself covered; exempt only
	// the exact streamed document endpoint (not the documents subtree or other
	// plugin routes) and the hosted upload routes (/api/uploads/*), which must
	// not have their bodies buffered by Proxy (docs/web-app/spikes/
	// ws03-fly-replay.md); both enforce their checks in the handler (withUser).
	// Pages: everything else except Next's assets and public/ files; desktop
	// passes page requests straight through.
	matcher: [
		"/api",
		"/api/((?!plugins/[^/]+/documents/markdown/?$|uploads/).*)",
		"/((?!api/|api$|_next/|favicon\\.ico$|fonts/|worklets/|siwc/|plugin-loader\\.js$).*)",
	],
};
