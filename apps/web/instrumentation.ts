/**
 * The web app's boot (spike WS20): replace the shared package's desktop
 * defaults with per-user ones. The real boot adds the hosted pieces
 * (env checks, Postgres user-data loader, leases, drain) and the shared
 * server boot (model catalog).
 */
export async function register() {
	if (process.env.NEXT_RUNTIME !== "nodejs") return;
	const path = await import("node:path");
	const { configureChatsDir } = await import("@orbitutor/server/data-root");
	const { requireUserId } = await import("./server/user.ts");
	const root = path.resolve(process.env.LH_DATA_DIR ?? "data");
	// Fail closed: no user context throws (requireUserId), never a shared folder.
	configureChatsDir(() => path.join(root, "users", requireUserId(), "chats"));
}
