import { NextResponse, type NextRequest } from "next/server";
import { apiRequestRefusal } from "@orbitutor/server/server/api-request-policy.ts";

function isApi(pathname: string): boolean {
	return pathname === "/api" || pathname.startsWith("/api/");
}

/** Protects API methods, including SSE and spending/settings routes. The one
 * streamed document route enforces the identical all-method request policy
 * inside its handler, avoiding Next's silently truncated Proxy body clone.
 * No public callback or worker bypass: legitimate self-HTTP still needs the capability.
 * Anything else (the matcher covers /api only) passes straight through. */
export function proxy(request: NextRequest): NextResponse {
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

export const config = {
	// Keep /api itself covered; exempt only the exact streamed endpoint, not
	// the documents subtree or other plugin routes. Must remain static literals.
	matcher: ["/api", "/api/((?!plugins/[^/]+/documents/markdown/?$).*)"],
};
