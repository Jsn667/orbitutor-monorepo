/**
 * Process helpers for tests and scripts that start a web server: a free
 * loopback port and an environment with no machine credentials or real
 * data folders (the same rules as apps/desktop/tests/helpers/next-dev-server.ts).
 */
import net from "node:net";
import path from "node:path";

/** A free TCP port on 127.0.0.1. */
export function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.unref();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as net.AddressInfo;
			server.close(() => resolve(port));
		});
	});
}

/** `env` without keys, tokens, app or Next variables, with HOME and the data
 * folders under `home`. */
export function isolatedEnv(env: NodeJS.ProcessEnv, home: string): Record<string, string | undefined> {
	const clean = Object.fromEntries(
		Object.entries(env).filter(
			([key]) =>
				!/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key) &&
				!/^(AWS_|GOOGLE_|GCLOUD_|CLOUDSDK_|AZURE_|ANTHROPIC_|OPENAI_|OPENROUTER_|GEMINI_|CUSTOM_OPENAI_|DEEPGRAM_|LH_|NEXT_|__NEXT)/.test(key) &&
				!["NODE_ENV", "NODE_OPTIONS", "NODE_PATH", "NODE_TEST_CONTEXT", "PORT", "ELECTRON_RUN_AS_NODE"].includes(key),
		),
	);
	return {
		...clean,
		HOME: home,
		USERPROFILE: home,
		XDG_CONFIG_HOME: path.join(home, "config"),
		XDG_CACHE_HOME: path.join(home, "cache"),
		LH_DATA_DIR: path.join(home, "data"),
		LH_AUTH_FILE: path.join(home, "auth.json"),
		LH_IGNORE_ENV_KEYS: "1",
		NEXT_TELEMETRY_DISABLED: "1",
	};
}
