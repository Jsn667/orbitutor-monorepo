import { defineConfig, globalIgnores } from "eslint/config";
import nextPlugin from "@next/eslint-plugin-next";
import tsParser from "@typescript-eslint/parser";

/**
 * The web app's import law (the desktop's, docs/web-app/RESTRUCTURE.md):
 *
 *   app/**   →  "@orbitutor/core" (the pure core barrel),
 *               "@orbitutor/server/server/index.ts" (the server barrel),
 *               "@orbitutor/server/routes/*" (the generated route mounts),
 *               "@orbitutor/ui/…" (the shared React layer) and this app's
 *               server surface (server/index.ts) and components — ONLY
 *   **       →  never another app
 *
 * tests/ and scripts/ are internal: the app/ rules do not apply.
 */
export default defineConfig([
	globalIgnores([".next/**", ".next-*/**", "node_modules/**", "data/**", "next-env.d.ts", "public/**"]),
	{
		files: ["**/*.{js,mjs,ts,tsx}"],
		languageOptions: {
			parser: tsParser,
			parserOptions: { ecmaVersion: "latest", sourceType: "module" },
		},
		plugins: { "@next/next": nextPlugin },
		rules: {
			...nextPlugin.configs.recommended.rules,
			"no-restricted-imports": [
				"error",
				{
					patterns: [
						{
							group: ["orbitutor", "orbitutor/*", "orbitutor-mobile", "orbitutor-mobile/*", "@orbitutor/website", "@orbitutor/website/*", "**/desktop/**", "**/mobile/**", "**/website/**"],
							message: "The web app never imports another app: shared code lives in @orbitutor/core, @orbitutor/server or @orbitutor/ui.",
						},
					],
				},
			],
		},
	},
	{
		// The temporary bridge to the e2e stack, until restructure stream E moves
		// apps/desktop/e2e to apps/web/e2e (tests/helpers/e2e-stack.ts).
		files: ["tests/helpers/e2e-stack.ts"],
		rules: { "no-restricted-imports": "off" },
	},
	{
		files: ["app/**/*.{js,mjs,ts,tsx}"],
		rules: {
			"no-restricted-imports": [
				"error",
				{
					patterns: [
						{
							group: ["@orbitutor/core/*", "!@orbitutor/core/session-core", "!@orbitutor/core/svg-image-source"],
							message: "app/ imports ONLY the pure core barrel: `from \"@orbitutor/core\"`.",
						},
						{
							regex: "^@orbitutor/server/(?!server/index\\.ts$|routes/)",
							message: "app/ imports ONLY the server barrel `@orbitutor/server/server/index.ts` and the generated route mounts.",
						},
						{
							regex: "^(\\.\\./)+server/(?!index\\.ts$|mount\\.ts$)",
							message: "app/ imports this app's server code through its surface `server/index.ts` (and the generated mounts through `server/mount.ts`).",
						},
					],
				},
			],
		},
	},
]);
