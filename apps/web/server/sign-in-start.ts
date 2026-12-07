/**
 * POST /api/auth/sign-in/start: the sign-in page's plain HTML form (works
 * before hydration and without JS). The form posts `provider` and
 * `callbackURL`; this asks Better Auth's own social sign-in endpoint for the
 * provider's authorize URL (Better Auth creates state + PKCE and sets its
 * cookies, applies its rate limit, origin and callback checks) and answers
 * 302 to that URL with Better Auth's cookies. One round trip fewer than the
 * old fetch-then-navigate button.
 *
 * Refusals: desktop 404; cross-site (Origin ≠ BETTER_AUTH_URL) 403; a body
 * that is not a small urlencoded form, an unknown provider or a callbackURL
 * that is not a relative path 400; Better Auth's rate limit passes through
 * as 429. Any other failure goes back to /sign-in?error=… (the page shows
 * the failure).
 */
import { signInButtons } from "./auth-providers.ts";
import { isSafeCallbackPath } from "./callback-url.ts";
import { isHosted } from "./mode.ts";
import { appOrigin, hostedCsrfRefusal } from "./request-guards.ts";

export const SIGN_IN_START_PATH = "/api/auth/sign-in/start";
const DEFAULT_CALLBACK = "/chat/new";
const MAX_FORM_BYTES = 4096;
/** Request headers Better Auth reads for the sign-in call. */
const FORWARDED_HEADERS = ["cookie", "origin", "fly-client-ip", "user-agent", "sec-fetch-site"];
const NO_STORE = { "Cache-Control": "no-store" };

const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });

async function readForm(request: Request): Promise<URLSearchParams | null> {
	const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
	if (type !== "application/x-www-form-urlencoded") return null;
	if (Number(request.headers.get("content-length") ?? 0) > MAX_FORM_BYTES) return null;
	const text = await request.text();
	return text.length > MAX_FORM_BYTES ? null : new URLSearchParams(text);
}

export async function handleSignInStart(request: Request): Promise<Response> {
	if (!isHosted()) return new Response(null, { status: 404 });
	const csrf = hostedCsrfRefusal(request);
	if (csrf) return refuse(403, csrf);
	const origin = appOrigin();
	if (!origin) return refuse(500, "Sign-in is not configured.");
	const form = await readForm(request);
	if (!form) return refuse(400, "Expected a sign-in form.");
	const provider = form.get("provider");
	if (!provider || !signInButtons().some((p) => p.id === provider)) return refuse(400, "Unknown sign-in provider.");
	const callbackURL = form.get("callbackURL") ?? DEFAULT_CALLBACK;
	if (!isSafeCallbackPath(callbackURL)) return refuse(400, "Invalid callbackURL: only a relative path is allowed");

	const headers = new Headers({ "content-type": "application/json" });
	for (const name of FORWARDED_HEADERS) {
		const value = request.headers.get(name);
		if (value !== null) headers.set(name, value);
	}
	const { getAuth } = await import("./auth.ts");
	const started = await getAuth().handler(new Request(new URL("/api/auth/sign-in/social", origin), {
		method: "POST",
		headers,
		body: JSON.stringify({ provider, callbackURL, errorCallbackURL: "/sign-in", disableRedirect: true }),
	}));
	if (started.status === 429) return started;
	const body = (await started.json().catch(() => null)) as { url?: unknown } | null;
	const target = started.ok && typeof body?.url === "string" ? body.url : undefined;
	const response = new Response(null, {
		status: 302,
		headers: { Location: target ?? new URL("/sign-in?error=sign_in_failed", origin).toString(), ...NO_STORE },
	});
	if (target) for (const cookie of started.headers.getSetCookie()) response.headers.append("set-cookie", cookie);
	return response;
}
