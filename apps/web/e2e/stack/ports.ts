/**
 * Ports and the child environment of the e2e processes.
 */
import net from "node:net";
import path from "node:path";

export function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address() as net.AddressInfo;
			srv.close(() => resolve(port));
		});
		srv.on("error", reject);
	});
}

/** The parent env without credentials and without dev or test switches,
 * with HOME and the data and auth files under `home`. */
export function isolatedEnv(env: NodeJS.ProcessEnv, home: string): Record<string, string | undefined> {
	const clean = Object.fromEntries(
		Object.entries(env).filter(
			([key]) =>
				!/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key) &&
				!/^(AWS_|GOOGLE_|GCLOUD_|CLOUDSDK_|AZURE_|ANTHROPIC_|OPENAI_|OPENROUTER_|GEMINI_|CUSTOM_OPENAI_|DEEPGRAM_|LH_|NEXT_|__NEXT|ORBITUTOR_)/.test(key) &&
				!["NODE_ENV", "NODE_OPTIONS", "NODE_PATH", "NODE_TEST_CONTEXT", "PORT", "HOSTNAME", "ELECTRON_RUN_AS_NODE"].includes(key),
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
