/**
 * The web app's boot (spike WS20): replace the shared package's desktop
 * defaults with per-user ones. The real boot adds the hosted pieces
 * (env checks, Postgres user-data loader, leases, drain) and the shared
 * server boot (model catalog).
 */
export async function register() {
	if (process.env.NEXT_RUNTIME !== "nodejs") return;
	const { bootWeb } = await import("./server/boot.ts");
	bootWeb();
}
