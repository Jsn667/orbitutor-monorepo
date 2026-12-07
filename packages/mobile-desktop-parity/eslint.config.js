// The phone's lint rules (apps/mobile/eslint.config.js), plus Node globals
// for this package's CommonJS config files.
const { defineConfig } = require("eslint/config");
const globals = require("globals");
const mobileConfig = require("../../apps/mobile/eslint.config.js");

module.exports = defineConfig([
	mobileConfig,
	{
		files: ["**/*.cjs"],
		languageOptions: { globals: globals.node, sourceType: "commonjs" },
	},
]);
