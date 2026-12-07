import { testSignInAllowed } from "../../../../server/auth-mode.ts";
import { USER_COOKIE } from "../../../../server/user.ts";

export const dynamic = "force-dynamic";

/** Stand-in for the mock-oidc sign-in: refused unless testSignInAllowed(). */
export async function POST(request: Request): Promise<Response> {
	if (!testSignInAllowed()) return Response.json({ error: "Test sign-in is not available." }, { status: 404 });
	const { user } = (await request.json()) as { user?: string };
	if (!user || !/^[a-z0-9-]{1,40}$/.test(user)) return Response.json({ error: "Bad user" }, { status: 400 });
	return Response.json({ user }, { headers: { "Set-Cookie": `${USER_COOKIE}=${user}; Path=/; HttpOnly; SameSite=Lax` } });
}
