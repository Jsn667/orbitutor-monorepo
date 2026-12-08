/**
 * The `app/api/auth/[...all]` route handler: Better Auth. Better Auth (and
 * its Postgres pool) is imported on the first request.
 */
export async function hostedAuthHandler(request: Request): Promise<Response> {
	const { getAuth } = await import("./auth.ts");
	return getAuth().handler(request);
}
