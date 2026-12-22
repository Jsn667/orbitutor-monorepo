/**
 * Builds the desktop lesson engine for the phone (issue 12): one file,
 * .cache/solo-engine/engine.js (not in git). The engine comes from the shared
 * packages (packages/server, packages/core); this app never bundles a file of
 * apps/desktop (ADR 0002), and the build fails if one gets in. Server files
 * that need the computer get the phone versions in src/solo/engine/. A Node
 * module that the phone does not have makes the build fail, so a change in
 * the packages cannot bring one in without notice.
 */
/* global __dirname */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../..");
const MONOREPO = path.resolve(ROOT, "../..");
const ENGINE = path.join(ROOT, "src/solo/engine");
const OUT = path.join(ROOT, ".cache/solo-engine");

/** Server files (relative to packages/server) that the phone replaces. */
const REPLACED =
	/^src\/(config|agent\/(models|prompt-segments|provider-events|background-capture|tools\/(read|ls|find|grep|learner-image|pdf-figure|fs-shared)))\.ts$/;
/** Prompt parts about tools that the phone does not have. */
const NO_PROMPT =
	/^(shared\/(30-learner-files|35-side-conversations)|teacher\/(40-jobs|50-demos|55-images))\.md$/;
const PHONE_PROMPT =
	"## This session runs on a phone\n\n" +
	"You have no tools for files, web research, PDFs, images, demos, figures or background agents. " +
	"Where these instructions mention one, work from your own " +
	"knowledge and from this session. Never offer or promise one. Plain text, math and Mermaid diagrams work.";

const serverOf = (root) => path.join(root, "packages/server");

/** The prompt parts of each agent, in the order of the desktop's own rules. */
function prompts(esbuild, root) {
	const server = serverOf(root);
	const out = path.join(OUT, "prompts.cjs");
	esbuild.buildSync({
		entryPoints: [path.join(server, "src/agent/prompt-segments.ts")],
		bundle: true,
		platform: "node",
		format: "cjs",
		outfile: out,
		// config.ts finds packages/server (and its prompts) from its own URL.
		define: { "import.meta.url": JSON.stringify(`file://${server}/src/config.ts`) },
		logLevel: "error",
	});
	delete require.cache[out];
	const { effectivePromptSegments } = require(out);
	return Object.fromEntries(
		["prober", "teacher", "practice"].map((agent) => {
			const parts = effectivePromptSegments(agent, {})
				.filter((s) => !NO_PROMPT.test(s.path))
				.map((s) => ({ path: s.path, text: s.sourceText }));
			if (parts.length < 4 || parts.some((p) => !p.text.trim()))
				throw new Error(`solo engine: the ${agent} prompt is not complete`);
			return [agent, [...parts, { path: "phone.md", text: PHONE_PROMPT }]];
		}),
	);
}

/** Builds the bundle and gives its path. `monorepoRoot` has the root node_modules. */
exports.buildSoloEngine = function buildSoloEngine(monorepoRoot = MONOREPO) {
	const root = fs.realpathSync(monorepoRoot);
	const esbuild = require(path.join(root, "node_modules/esbuild"));
	fs.mkdirSync(OUT, { recursive: true });
	const outfile = path.join(OUT, "engine.js");
	const options = {
		entryPoints: [path.join(ENGINE, "entry.ts")],
		bundle: true,
		outfile,
		format: "cjs",
		platform: "neutral",
		target: "es2022",
		// Hermes has no async generators.
		supported: { "async-generator": false, "for-await": false },
		mainFields: ["module", "main"],
		conditions: ["import", "default"],
		nodePaths: [path.join(root, "node_modules")],
		define: {
			__PROMPTS__: JSON.stringify(prompts(esbuild, root)),
			// The engine skips the graph and the summaries under tests. The phone's tests need them.
			"process.env.NODE_ENV": '"production"',
		},
		alias: {
			"node:crypto": path.join(ROOT, "src/shims/node-crypto.ts"),
			"lh-model-catalog": path.join(
				root,
				"node_modules/@earendil-works/pi-ai/dist/models.generated.js",
			),
		},
		// Each request that does not name its own fetch is for Google (D-026).
		inject: [path.join(ENGINE, "google-fetch.ts")],
		logLevel: "error",
		metafile: true,
	};
	// esbuild's sync API has no plugins, so a child process runs the build.
	require("node:child_process").execFileSync(
		process.execPath,
		[__filename, JSON.stringify({ root, options })],
		{ stdio: ["ignore", "ignore", "inherit"] },
	);
	return outfile;
};

/** The file that an import names, for the check against REPLACED. */
function importedFile(server, spec, resolveDir) {
	const own = /^(@orbitutor\/server|#server)\//.exec(spec);
	const file = own
		? path.join(server, "src", spec.slice(own[0].length))
		: path.resolve(resolveDir, spec);
	return /\.[cm]?[jt]sx?$/.test(file) ? file : `${file}.ts`;
}

if (require.main === module) {
	const { root, options } = JSON.parse(process.argv[2]);
	const esbuild = require(path.join(root, "node_modules/esbuild"));
	const server = fs.realpathSync(serverOf(root));
	const desktop = fs.realpathSync(path.join(root, "apps/desktop"));
	const shared = path.join(ENGINE, "replacements.ts");
	const replace = {
		name: "phone-versions",
		setup(build) {
			build.onResolve({ filter: /^(\.|@orbitutor\/server\/|#server\/)/ }, (a) => {
				const file = importedFile(server, a.path, a.resolveDir);
				// The Anthropic package reads sign-in files with these. The phone has only keys.
				if (/@anthropic-ai\/sdk\/.*\/node\.mjs$/.test(file))
					return { path: path.join(path.dirname(shared), "no-node.ts") };
				if (/pi-ai\/dist\/(utils\/provider-env|env-api-keys)\.js$/.test(file))
					return { path: shared };
				const name = path.relative(server, file);
				if (!name.startsWith("..") && REPLACED.test(name)) return { path: shared };
				return undefined;
			});
		},
	};
	esbuild.build({ ...options, plugins: [replace] }).then(
		(r) => {
			const fromDesktop = Object.keys(r.metafile.inputs).filter((input) =>
				path.resolve(input).startsWith(`${desktop}${path.sep}`),
			);
			if (fromDesktop.length) {
				console.error(
					`solo engine: these files come from apps/desktop (ADR 0002):\n${fromDesktop.join("\n")}`,
				);
				process.exit(1);
			}
			if (process.env.SOLO_ENGINE_META)
				fs.writeFileSync(process.env.SOLO_ENGINE_META, JSON.stringify(r.metafile));
		},
		() => process.exit(1),
	);
}
