import { defineConfig, globalIgnores } from "eslint/config";
import nextPlugin from "@next/eslint-plugin-next";
import tsParser from "@typescript-eslint/parser";
import importPlugin from "eslint-plugin-import";

/**
 * ESLint with one job here: ENFORCE THE IMPORT LAW (the shell/core
 * architecture, docs/architecture.md). Everything else stays out of the
 * way — this is not a style linter.
 *
 *   components/**  →  "@orbitutor/core"  (the pure core barrel) — ONLY
 *   app/**         →  "@orbitutor/core" + "@orbitutor/server/server/index.ts"
 *                    (the server barrel) + "@orbitutor/server/routes/*" (the
 *                    generated route mounts) — ONLY
 *   packages/core  →  a separate workspace package with no dependency on
 *                    this app (adapters implement core/ports.ts)
 *   the agent layer and the server layer live in @orbitutor/server; its own
 *   eslint.config.mjs keeps the agent → server/store law.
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
							message:
								"app/ (transport + server components) imports ONLY the barrels: `@orbitutor/core` and `@orbitutor/server/server/index.ts` (architecture: docs/architecture.md).",
						},
					],
				},
			],
		},
	},
	{
		// The shell sees only the core barrel. session-core and svg-image-source
		// were shell files before core became @orbitutor/core, so they stay open.
		files: ["components/**/*.{js,mjs,ts,tsx}", "app/**/*.{js,mjs,ts,tsx}"],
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
	{
		// app/ reaches the shared server through its barrel and the generated
		// route mounts only.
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
						{
							regex: "^@orbitutor/server/(?!server/index\\.ts$|routes/)",
							message: "app/ imports ONLY the server barrel `@orbitutor/server/server/index.ts` and the generated route mounts (architecture: docs/architecture.md).",
						},
					],
				},
			],
		},
	},
]);
