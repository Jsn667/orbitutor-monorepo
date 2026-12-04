// Metro config: the phone app imports shared code from the @orbitutor/core
// workspace package (packages/core). Expo's getDefaultConfig finds the
// monorepo root and watches it, and resolves packages from the root
// node_modules, where npm workspaces hoist them.
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);

// Shiki (code colors, issue 05 slice B) is the copy that the desktop's
// @streamdown/code uses, with the same version.
config.resolver.nodeModulesPaths = [
	...(config.resolver.nodeModulesPaths ?? []),
	path.resolve(monorepoRoot, "node_modules/@streamdown/code/node_modules"),
];

// The shared core has two require cycles (native-messages and compaction,
// plugin-questions and plugin-submissions). The phone cannot change them.
// Without this pattern, each dev launch warns, and the warning shows a toast
// that covers the bottom buttons on a small iPhone.
config.resolver.requireCycleIgnorePatterns = [
	...(config.resolver.requireCycleIgnorePatterns ?? []),
	/(^|[/\\])packages[/\\]core[/\\]src[/\\]/,
];

// The math and Mermaid island pages (issue 05 slice C), built from the
// desktop's KaTeX and Mermaid files into .cache/ (not in git).
const { buildIslandPages } = require("./scripts/island-pages/build.cjs");
const islandPages = buildIslandPages();

// The desktop lesson engine for lessons on the phone (issue 12).
const { buildSoloEngine } = require("./scripts/solo-engine/build.cjs");

const shims = {
	"lh-island-pages": islandPages,
	"lh-solo-engine": buildSoloEngine(),
	"node:crypto": path.resolve(projectRoot, "src/shims/node-crypto.ts"),
	crypto: path.resolve(projectRoot, "src/shims/node-crypto.ts"),
};

const upstreamResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
	if (shims[moduleName]) return { type: "sourceFile", filePath: shims[moduleName] };
	return (upstreamResolve ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
