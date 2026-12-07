import { defineConfig, globalIgnores } from "eslint/config";
import tsParser from "@typescript-eslint/parser";
import packageBoundaries from "../../scripts/eslint-package-boundaries.mjs";

/** The shared Node layer never imports an app (docs/web-app/RESTRUCTURE.md). */
export default defineConfig([
	globalIgnores(["node_modules/**", "core-plugins/**"]),
	{
		files: ["**/*.{js,mjs,cjs,ts,mts,tsx}"],
		languageOptions: {
			parser: tsParser,
			parserOptions: { ecmaVersion: "latest", sourceType: "module" },
		},
		plugins: { "package-boundaries": packageBoundaries },
		rules: { "package-boundaries/boundaries": ["error", { serverRuntime: "allow" }] },
	},
]);
