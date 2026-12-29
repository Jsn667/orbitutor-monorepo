/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// The desktop's registrations that load no store (app info, folders, API policy).
		const { installDesktopBasics } = await import("./src/server/basics.ts");
		installDesktopBasics();
		// The desktop's provider registrations (Claude Code, subscriptions; they
		// load the stores).
		const { bootDesktop } = await import("./src/server/boot.ts");
		bootDesktop();
		// The writes of the lessons that a stop interrupted are complete before a lesson opens.
		const { startTrash } = await import("@orbitutor/server/server/trash.ts");
		startTrash();
		// The web/dev ChatGPT/subscription owner installs itself as the
		// subscription runtime when loaded (inert under the Electron shell,
		// webSubscriptionsEnabled).
		await import("./src/server/web-subscriptions.ts");
		const { initializeModelCatalog } = await import("@orbitutor/server/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { initializePlugins } = await import("@orbitutor/server/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
	}
}
