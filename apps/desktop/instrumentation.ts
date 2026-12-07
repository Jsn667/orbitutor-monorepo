/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// The desktop's registrations into the shared packages (app info, …).
		// Hosted mode still runs from this app until restructure D2 and keeps
		// the same registrations, so its behaviour is unchanged.
		const { bootDesktop } = await import("./src/server/boot.ts");
		bootDesktop();
		// The web/dev ChatGPT/subscription owner installs itself as the
		// subscription runtime when loaded (inert under the Electron shell and
		// in hosted mode, webSubscriptionsEnabled).
		await import("./src/server/web-subscriptions.ts");
		if (process.env.ORBITUTOR_HOSTED === "1") {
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
