import { NextResponse, type NextRequest } from "next/server";
import { USER_COOKIE } from "./server/user.ts";

/**
 * The web app's proxy (spike WS20; the real one is the hosted proxy:
 * capabilities, CSRF, session, ownership). Here: same-origin mutations only,
 * a user cookie for /api (except the public spike routes), pages → /sign-in.
 */
const NO_STORE = { "Cache-Control": "no-store" };
const PUBLIC = ["/api/healthz", "/api/spike/"];

export function proxy(request: NextRequest): Response {
	const { pathname } = request.nextUrl;
	const isApi = pathname === "/api" || pathname.startsWith("/api/");
	if (isApi && !["GET", "HEAD"].includes(request.method)) {
		const origin = request.headers.get("origin");
		if (origin !== request.nextUrl.origin) return NextResponse.json({ error: "Cross-origin request refused." }, { status: 403, headers: NO_STORE });
	}
	if (PUBLIC.some((p) => pathname === p || pathname.startsWith(p)) || pathname === "/sign-in") return NextResponse.next();
	if (request.cookies.has(USER_COOKIE)) return NextResponse.next();
	if (isApi) return NextResponse.json({ error: "Sign-in required." }, { status: 401, headers: NO_STORE });
	return NextResponse.redirect(new URL("/sign-in", request.nextUrl), { headers: NO_STORE });
}

export const config = {
	matcher: ["/api", "/api/:path*", "/((?!_next/|favicon\\.ico$).*)"],
};
