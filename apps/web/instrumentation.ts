/**
 * The web app's boot, once per server process (Node runtime only).
 *
 *  0. The app's identity and folders (server/app.ts): the package's
 *     config.ts reads the folders while it loads.
 *  1. Every hook of the server package next (server/hooks.ts): some package
 *     modules read them while they load (packages/server/HOOKS.md), and the
 *     registry scope no longer throws when unconfigured, so no request may
 *     run before them. tests/hosted-hooks.test.ts keeps hooks.ts's import
 *     graph free of those modules.
 *  2. bootHosted() (server/boot.ts): the environment checks, the auth
 *     config, the event scope, the Postgres user-data loader under the lease
 *     fence, the load/unload lifecycle, the SIGTERM drain and the purge
 *     sweeper. No user exists at boot: each user's plugin runtime and
 *     recovery start when their data loads (server/lifecycle.ts).
 *  3. The shared model catalog.
 */
export async function register() {
	if (process.env.NEXT_RUNTIME !== "nodejs") return;
	const { installWebApp } = await import("./server/app.ts");
	installWebApp();
	const { installHostedHooks } = await import("./server/hooks.ts");
	installHostedHooks();
	const { bootHosted } = await import("./server/boot.ts");
	bootHosted();
	const { initializeModelCatalog } = await import("@orbitutor/server/server/remote-model-catalog.ts");
	initializeModelCatalog();
}
