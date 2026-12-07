/**
 * The package law of the restructure (docs/web-app/RESTRUCTURE.md):
 *
 *   - `@orbitutor/ui` never imports `@orbitutor/server` runtime code; type-only
 *     imports (`import type …`, `import { type X }`) are allowed.
 *   - no package under packages/ imports an app (`orbitutor`, `@orbitutor/web`,
 *     the phone or the website), by name, by the desktop's `@/` alias, or by a
 *     relative path into apps/.
 *
 * Used as a local ESLint plugin by packages/ui and packages/server, so the
 * rule needs no extra dependency. Options: { serverRuntime: "forbid" | "allow",
 * allowServer: [specifiers], allowApp: [regex sources] } — `allowServer` lists
 * the exact server modules the UI may import at runtime (pure modules both
 * sides share); `allowApp` lists app imports a package still needs until a
 * later stream removes them (each pattern says which and why at its use).
 */
const APP_NAMES = ["orbitutor", "orbitutor-mobile", "@orbitutor/web", "@orbitutor/website"];

const isApp = (spec) =>
	APP_NAMES.some((name) => spec === name || spec.startsWith(`${name}/`)) ||
	spec.startsWith("@/") ||
	/(^|\/)apps\//.test(spec);
const isServer = (spec) => spec === "@orbitutor/server" || spec.startsWith("@orbitutor/server/");

/** True when the declaration brings in types only. */
function typeOnly(node) {
	if (node.importKind === "type" || node.exportKind === "type") return true;
	const specifiers = node.specifiers ?? [];
	return specifiers.length > 0 && specifiers.every((s) => s.importKind === "type" || s.exportKind === "type");
}

const boundaries = {
	meta: {
		type: "problem",
		schema: [{
			type: "object",
			properties: { serverRuntime: { enum: ["forbid", "allow"] }, allowServer: { type: "array", items: { type: "string" } }, allowApp: { type: "array", items: { type: "string" } } },
			additionalProperties: false,
		}],
	},
	create(context) {
		const { serverRuntime = "forbid", allowServer = [], allowApp = [] } = context.options[0] ?? {};
		const appAllowed = allowApp.map((source) => new RegExp(source));
		function check(node, source, types) {
			if (!source || typeof source.value !== "string") return;
			const spec = source.value;
			if (isApp(spec) && !appAllowed.some((pattern) => pattern.test(spec))) {
				context.report({ node: source, message: `Packages never import an app ("${spec}"): move the shared code into a package instead.` });
			} else if (serverRuntime === "forbid" && isServer(spec) && !types && !allowServer.includes(spec)) {
				context.report({ node: source, message: `@orbitutor/ui imports @orbitutor/server for types only ("${spec}"): use \`import type\`.` });
			}
		}
		return {
			ImportDeclaration: (node) => check(node, node.source, typeOnly(node)),
			ExportNamedDeclaration: (node) => check(node, node.source, typeOnly(node)),
			ExportAllDeclaration: (node) => check(node, node.source, node.exportKind === "type"),
			ImportExpression: (node) => check(node, node.source, false),
			TSImportType: (node) => check(node, node.argument?.literal ?? node.argument, true),
		};
	},
};

export default { rules: { boundaries } };
