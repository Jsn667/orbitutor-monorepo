/**
 * Route inventory: every `app/api/**\/route.ts` and the HTTP methods it
 * exports, read from the filesystem so the isolation matrix covers new
 * routes without anyone remembering to add them.
 *
 * Methods are found in the forms the app uses (and the WS1 codemod will):
 *   export async function GET(…)      export function POST(…)
 *   export const PUT = handler        export const GET = withUser(…)
 *   export { handler as PATCH, DELETE }
 */
import fs from "node:fs";
import path from "node:path";

export const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export interface ApiRoute {
	/** `/api/chats/[id]/stream` — the Next route pattern. */
	pattern: string;
	/** Path of the route file relative to the app root. */
	file: string;
	methods: HttpMethod[];
	/** Dynamic segment names in order, e.g. ["id", "snapshotId"]. */
	params: string[];
}

export const APP_ROOT = path.resolve(import.meta.dirname, "..", "..");

const METHOD = HTTP_METHODS.join("|");
const FN_RE = new RegExp(`export\\s+(?:async\\s+)?function\\s+(${METHOD})\\b`, "g");
const CONST_RE = new RegExp(`export\\s+(?:const|let|var)\\s+(${METHOD})\\b`, "g");
const LIST_RE = /export\s*\{([^}]*)\}/g;

export function exportedMethods(source: string): HttpMethod[] {
	const found = new Set<HttpMethod>();
	const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
	for (const re of [FN_RE, CONST_RE]) for (const m of code.matchAll(re)) found.add(m[1] as HttpMethod);
	for (const m of code.matchAll(LIST_RE)) {
		for (const item of m[1]!.split(",")) {
			const name = item.trim().split(/\s+as\s+/).pop()?.trim();
			if (name && (HTTP_METHODS as readonly string[]).includes(name)) found.add(name as HttpMethod);
		}
	}
	return HTTP_METHODS.filter((m) => found.has(m));
}

function walk(dir: string, out: string[]) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) walk(full, out);
		else if (/^route\.(ts|tsx|js|mjs)$/.test(entry.name)) out.push(full);
	}
}

/** Route groups `(name)` and parallel/intercepting segments do not appear
 * in the URL. */
function toPattern(relDir: string): string {
	const segments = relDir.split(path.sep).filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@"));
	return `/${segments.join("/")}`;
}

export function routeInventory(appRoot = APP_ROOT): ApiRoute[] {
	const apiDir = path.join(appRoot, "app", "api");
	const files: string[] = [];
	walk(apiDir, files);
	return files
		.map((file) => {
			const rel = path.relative(path.join(appRoot, "app"), path.dirname(file));
			const pattern = toPattern(rel);
			return {
				pattern,
				file: path.relative(appRoot, file).split(path.sep).join("/"),
				methods: exportedMethods(fs.readFileSync(file, "utf8")),
				params: [...pattern.matchAll(/\[(?:\.\.\.)?([^\]]+)\]/g)].map((m) => m[1]!),
			};
		})
		.sort((a, b) => a.pattern.localeCompare(b.pattern));
}

/** Fill a pattern's dynamic segments. Catch-all values may be arrays. */
export function fillPattern(pattern: string, values: Record<string, string | string[]>): string {
	return pattern.replace(/\[(\.\.\.)?([^\]]+)\]/g, (_m, catchAll: string | undefined, name: string) => {
		const v = values[name];
		if (v === undefined) throw new Error(`no value for [${name}] in ${pattern}`);
		const parts = Array.isArray(v) ? v : catchAll ? v.split("/") : [v];
		return parts.map(encodeURIComponent).join("/");
	});
}
