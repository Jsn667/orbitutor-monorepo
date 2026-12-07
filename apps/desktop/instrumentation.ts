/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// The desktop's registrations that load no store (app info, API policy).
		const { installDesktopBasics } = await import("./src/server/basics.ts");
		installDesktopBasics();
		const hosted = process.env.ORBITUTOR_HOSTED === "1";
		if (hosted) {
			// Hosted: the server package's hooks are installed before any
			// package module loads: some read them at import time
			// (packages/server/HOOKS.md). They replace the API policy above.
			const { installHostedHooks } = await import("./src/server/hosted/hooks.ts");
			installHostedHooks();
		}
		// The desktop's provider registrations (Claude Code, subscriptions; they
		// load the stores). Hosted mode still runs from this app until
		// restructure D2 and keeps them, so its behaviour is unchanged.
		const { bootDesktop } = await import("./src/server/boot.ts");
		bootDesktop();
		// The web/dev ChatGPT/subscription owner installs itself as the
		// subscription runtime when loaded (inert under the Electron shell and
		// in hosted mode, webSubscriptionsEnabled).
		await import("./src/server/web-subscriptions.ts");
		if (hosted) {
			// Hosted: every seam is configured in one place (boot checks, the
			// user-data loader, the lifecycle, the drain). No user exists at
			// boot: each user's plugin runtime and recovery start when their
			// data loads (src/server/hosted/lifecycle.ts).
			const { bootHosted } = await import("./src/server/hosted/boot.ts");
			bootHosted();
			const { initializeModelCatalog } = await import("@orbitutor/server/server/remote-model-catalog.ts");
			initializeModelCatalog();
			return;
		}
		const { initializeModelCatalog } = await import("@orbitutor/server/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { initializePlugins } = await import("@orbitutor/server/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
	}
}
