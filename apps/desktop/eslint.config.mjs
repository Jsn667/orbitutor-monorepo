import { defineConfig, globalIgnores } from "eslint/config";
import nextPlugin from "@next/eslint-plugin-next";
import tsParser from "@typescript-eslint/parser";
import importPlugin from "eslint-plugin-import";

/**
 * ESLint with one job here: ENFORCE THE IMPORT LAW (the shell/core
 * architecture, docs/architecture.md). Everything else stays out of the
 * way — this is not a style linter.
 *
 *   app/**         →  "@orbitutor/core" + "@/src/server" (the server barrel) — ONLY
 *                    (+ "@orbitutor/ui/…", the shared React layer, which has
 *                    its own law in packages/ui/eslint.config.mjs)
 *   packages/core  →  a separate workspace package with no dependency on
 *                    this app, so it cannot import src/agent, src/server,
 *                    src/store (adapters implement core/ports.ts)
 *   src/agent/**   →  never imports src/server, src/store (dependencies —
 *                    the storage ports, the composition — arrive via
 *                    factories/closures from the chat-handler), except the
 *                    pure hosted policy (src/server/hosted/{mode,capabilities}.ts)
 *
 * tests/ and scripts/ are internal — unrestricted.
 */

export default defineConfig([
	// electron/** — the desktop shell: plain Node, no framework, outside the
// import law (same rationale as scripts/).
	globalIgnores([".next/**", ".next-e2e/**", "node_modules/**", "data/**", "next-env.d.ts", "scripts/**", "electron/**", "dist/**", "dist-personal/**"]),
	{
		files: ["**/*.{js,mjs,ts,tsx}"],
		languageOptions: {
			parser: tsParser,
			parserOptions: { ecmaVersion: "latest", sourceType: "module" },
		},
		plugins: { "@next/next": nextPlugin, import: importPlugin },
		settings: {
			"import/resolver": { typescript: { alwaysTryTypes: true } },
		},
		rules: {
			...nextPlugin.configs.recommended.rules,
			"import/no-restricted-paths": [
				"error",
				{
					zones: [
						{
							target: "./app",
							from: "./src",
							except: ["./server/index.ts"],
							message:
								"app/ (transport + server components) imports ONLY the barrels: `@orbitutor/core` and `@/src/server` (architecture: docs/architecture.md).",
						},
						{
							target: "./src/agent",
							from: ["./src/server", "./src/store"],
							// The pure hosted-mode policy (mode switch + capability table,
							// docs/web-app/PLAN.md WS7) guards agent entry points too.
							except: ["./hosted/mode.ts", "./hosted/capabilities.ts"],
							message:
								"The agent layer receives its dependencies (storage ports via factories/closures) — it never imports the server layer or store adapters (architecture: docs/architecture.md).",
						},
					],
				},
			],
		},
	},
	{
		// The shell sees only the core barrel. session-core and svg-image-source
		// were shell files before core became @orbitutor/core, so they stay open.
		files: ["app/**/*.{js,mjs,ts,tsx}"],
		rules: {
			"no-restricted-imports": [
				"error",
				{
					patterns: [
						{
							group: ["@orbitutor/core/*", "!@orbitutor/core/session-core", "!@orbitutor/core/svg-image-source"],
							message: "The shell imports ONLY the pure core barrel: `from \"@orbitutor/core\"` (architecture: docs/architecture.md).",
						},
					],
				},
			],
		},
	},
]);
