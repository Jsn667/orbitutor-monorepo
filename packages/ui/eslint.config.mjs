import { defineConfig, globalIgnores } from "eslint/config";
import nextPlugin from "@next/eslint-plugin-next";
import tsParser from "@typescript-eslint/parser";
import packageBoundaries from "../../scripts/eslint-package-boundaries.mjs";

/**
 * The shared React layer's import law (docs/web-app/RESTRUCTURE.md):
 *
 *   src/**   →  "@orbitutor/core" (the pure core barrel) — the shell sees only
 *              the barrel, as components/ did in the desktop
 *   **       →  never an app; `@orbitutor/server` for types only, except the
 *              pure modules both sides share (allowServer below)
 *
 * tests/ and scripts/ are internal: the core-barrel rule does not apply.
 */
const SHARED_SERVER_MODULES = [
	// Pure (no Node, no DOM) lists the client and the server both check
	// against. Open question (stream B report): their final home.
	"@orbitutor/server/lib/notes-import-limits.ts",
	"@orbitutor/server/lib/upload-types.ts",
];

export default defineConfig([
	globalIgnores(["node_modules/**", "public/**"]),
	{
		files: ["**/*.{js,mjs,ts,tsx}"],
		languageOptions: {
			parser: tsParser,
			parserOptions: { ecmaVersion: "latest", sourceType: "module" },
		},
		plugins: { "@next/next": nextPlugin, "package-boundaries": packageBoundaries },
		rules: {
			...nextPlugin.configs.recommended.rules,
			"package-boundaries/boundaries": ["error", { serverRuntime: "forbid", allowServer: SHARED_SERVER_MODULES }],
		},
	},
	{
		// The shell sees only the core barrel. session-core and svg-image-source
		// were shell files before core became @orbitutor/core, so they stay open.
		files: ["src/**/*.{js,mjs,ts,tsx}"],
		rules: {
			"no-restricted-imports": [
				"error",
				{
					patterns: [
						{
							group: ["@orbitutor/core/*", "!@orbitutor/core/session-core", "!@orbitutor/core/svg-image-source"],
							message: "The shell imports ONLY the pure core barrel: `from \"@orbitutor/core\"` (architecture: apps/desktop/docs/architecture.md).",
						},
					],
				},
			],
		},
	},
]);
