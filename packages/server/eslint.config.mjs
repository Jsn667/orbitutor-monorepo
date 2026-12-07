import { defineConfig, globalIgnores } from "eslint/config";
import tsParser from "@typescript-eslint/parser";
import importPlugin from "eslint-plugin-import";
import packageBoundaries from "../../scripts/eslint-package-boundaries.mjs";

/**
 * The import law of the shared Node layer (docs/web-app/RESTRUCTURE.md,
 * apps/desktop/docs/architecture.md). Not a style linter.
 *
 *   - the package never imports an app — except, until restructure D1/D2
 *     move them out, the desktop's hosted modules, its package.json (the app
 *     version) and the Electron subscription bridges (allowApp below);
 *   - src/agent/** never imports src/server, src/store (dependencies — the
 *     storage ports, the composition — arrive via factories/closures from
 *     the chat-handler).
 *
 * tests/ and scripts/ are internal for the agent law. The plugin projects
 * (plugins/) are separate npm projects with their own checks.
 */
export default defineConfig([
	globalIgnores(["node_modules/**", "data/**", "plugins/**", "core-plugins/**", ".core-plugins-*/**", "dist/**"]),
	{
		files: ["**/*.{js,mjs,cjs,ts,mts,tsx}"],
		languageOptions: {
			parser: tsParser,
			parserOptions: { ecmaVersion: "latest", sourceType: "module" },
		},
		plugins: { "package-boundaries": packageBoundaries, import: importPlugin },
		settings: {
			"import/resolver": { typescript: { alwaysTryTypes: true } },
		},
		rules: {
			"package-boundaries/boundaries": ["error", {
				serverRuntime: "allow",
				allowApp: [
					// Temporary bridges (restructure stream A): removed by D1 (hooks) and D2 (hosted → apps/web).
					"^(\\.\\./)+apps/desktop/src/server/hosted/[\\w-]+\\.ts$",
					"^(\\.\\./)+apps/desktop/package\\.json$",
					"^(\\.\\./)+apps/desktop/electron/[\\w-]+\\.cjs$",
				],
			}],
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
