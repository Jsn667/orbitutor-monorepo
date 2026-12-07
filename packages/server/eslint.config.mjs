import { defineConfig, globalIgnores } from "eslint/config";
import tsParser from "@typescript-eslint/parser";
import importPlugin from "eslint-plugin-import";

/**
 * ESLint with one job here: ENFORCE THE IMPORT LAW inside the shared server
 * package (the shell/core architecture, apps/desktop/docs/architecture.md).
 * Not a style linter.
 *
 *   src/agent/**  →  never imports src/server, src/store (dependencies — the
 *                    storage ports, the composition — arrive via
 *                    factories/closures from the chat-handler), except the
 *                    pure hosted policy (apps/desktop/src/server/hosted/
 *                    {mode,capabilities}.ts, until the hosted code moves out)
 *
 * tests/ and scripts/ are internal — unrestricted. The plugin projects
 * (plugins/) are separate npm projects with their own checks.
 */
export default defineConfig([
	globalIgnores(["node_modules/**", "data/**", "plugins/**", "core-plugins/**", ".core-plugins-*/**", "dist/**", "scripts/**", "runtime/**"]),
	{
		files: ["**/*.{js,mjs,ts,tsx}"],
		languageOptions: {
			parser: tsParser,
			parserOptions: { ecmaVersion: "latest", sourceType: "module" },
		},
		plugins: { import: importPlugin },
		settings: {
			"import/resolver": { typescript: { alwaysTryTypes: true } },
		},
		rules: {
			"import/no-restricted-paths": [
				"error",
				{
					zones: [
						{
							target: "./src/agent",
							from: ["./src/server", "./src/store"],
							message:
								"The agent layer receives its dependencies (storage ports via factories/closures) — it never imports the server layer or store adapters (architecture: apps/desktop/docs/architecture.md).",
						},
					],
				},
			],
		},
	},
]);
