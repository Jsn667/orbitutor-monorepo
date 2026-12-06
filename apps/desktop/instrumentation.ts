/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		if (process.env.ORBITUTOR_HOSTED === "1") {
			// Hosted boot check: refuses a test-only sign-in provider in production.
			const { assertHostedAuthConfig } = await import("./src/server/hosted/auth-providers.ts");
			assertHostedAuthConfig();
		}
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
	}
}
