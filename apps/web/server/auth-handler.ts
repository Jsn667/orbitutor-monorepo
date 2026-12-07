/**
 * The `app/api/auth/[...all]` route handler: Better Auth in hosted mode, 404
 * on the desktop. Better Auth (and its Postgres pool) is imported only when
 * hosted, so the desktop never loads it.
 */
import { isHosted } from "./mode.ts";

export async function hostedAuthHandler(request: Request): Promise<Response> {
	if (!isHosted()) return new Response(null, { status: 404 });
	const { getAuth } = await import("./auth.ts");
	return getAuth().handler(request);
}
