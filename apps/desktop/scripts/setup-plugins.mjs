/** Prepare source-plugin dependencies for checkout validation, never distribution.
 * Invoke through npm so npm_execpath works identically on Windows and Unix. */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

function runNpm(args, cwd) {
	const npm = process.env.npm_execpath;
	if (!npm) throw new Error("Run this helper through npm run plugins:setup");
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [npm, ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
		let output = "";
		child.stdout.on("data", chunk => (output += chunk));
		child.stderr.on("data", chunk => (output += chunk));
		child.on("error", reject);
		child.on("close", (code, signal) => {
			// Plugins run concurrently: print each command's output in one piece.
			process.stdout.write(`[plugin-setup] ${path.basename(cwd)}: npm ${args.join(" ")}\n${output}`);
			if (code === 0) resolve();
			else reject(new Error(`${path.basename(cwd)}: npm ${args.join(" ")} failed (${signal ?? code})`));
		});
	});
}

export async function setupPlugins(root, { run = runNpm } = {}) {
	const source = path.join(root, "plugins");
	const packages = readdirSync(source, { withFileTypes: true })
		.filter(entry => entry.isDirectory())
		.map(entry => path.join(source, entry.name))
		.filter(directory => existsSync(path.join(directory, "package.json")))
		.sort()
		.map(directory => {
			if (!existsSync(path.join(directory, "package-lock.json"))) throw new Error(`${path.basename(directory)}: package-lock.json is required for reproducible setup`);
			return { directory, manifest: JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) };
		});
	// Plugins are independent, so they set up concurrently; within one, the SDK comes before the locked install.
	await Promise.all(packages.map(async ({ directory, manifest }) => {
		if (typeof manifest.scripts?.sdk === "string") await run(["run", "sdk"], directory);
		await run(["ci"], directory);
	}));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	setupPlugins(path.resolve(import.meta.dirname, "..")).catch(error => {
		console.error("[plugin-setup]", error);
		process.exitCode = 1;
	});
}
