/**
 * Tenant-isolation classification of every API route and method.
 *
 * The route list comes from the filesystem (lib/route-inventory.ts). The
 * harness self-test fails when a route or method has no case here, and when
 * a case names a route or method that does not exist (unless it is marked
 * `pending` for a stream that will add it). Adding a route therefore forces
 * a decision about how user A is kept out of user B's data.
 *
 * Kinds:
 *   foreign-path   B's id in the URL → 403/404, no B data, B unchanged
 *   foreign-body   B's id in the JSON body → 403/404, no B data, B unchanged
 *   foreign-query  B's id in the query → 403/404 or an empty result, no B data
 *   own-scope      no foreign id: A's answer has no B data, A's write leaves B unchanged
 *   stream         SSE: A cannot attach to B's stream nor receive B's events
 *   shared-static  same bytes for every signed-in user, no user data (still 401 without session)
 *   hosted-off     refused in hosted mode (WS7): 403/404 for everyone
 *   exempt         public, no session (sign-in, health); checked by auth-security instead
 */
import type { HttpMethod } from "../lib/route-inventory.ts";
import type { GateName } from "../lib/product-gates.ts";

/** B's resources, created by the suite before the matrix runs. */
export interface ForeignIds {
	chatId: string;
	practiceChatId: string;
	threadId: string;
	snapshotId: string;
	jobId: string;
	nodeId: string;
	folderId: string;
	themeId: string;
	uploadId: string;
	pluginId: string;
}

export type Resource =
	| "activity"
	| "chat"
	| "side-chat"
	| "image"
	| "job"
	| "graph"
	| "source"
	| "key"
	| "custom-provider"
	| "model"
	| "settings"
	| "prompt"
	| "theme"
	| "plugin"
	| "search"
	| "stt"
	| "subscription"
	| "events"
	| "upload"
	| "account"
	| "auth"
	| "health";

interface Base {
	resource: Resource;
	/** Streams whose work this case also needs (besides the stack's own). */
	waitsOn?: GateName[];
	note?: string;
}

export type IsolationCase =
	| (Base & { kind: "foreign-path" })
	| (Base & { kind: "foreign-body"; bodies: (ids: ForeignIds) => unknown[] })
	| (Base & { kind: "foreign-query"; query: (ids: ForeignIds) => Record<string, string> })
	| (Base & { kind: "own-scope"; body?: unknown })
	| (Base & { kind: "stream"; foreign: boolean })
	| (Base & { kind: "shared-static" })
	| (Base & { kind: "hosted-off"; owner: GateName })
	| (Base & { kind: "exempt"; reason: string });

export interface RouteCases {
	/** Set when the route does not exist yet; the stream adds it. */
	pending?: GateName;
	/** Per method; "*" covers any method the route exports. */
	methods: Partial<Record<HttpMethod | "*", IsolationCase>>;
}

const chat = (extra: Partial<Base> = {}): IsolationCase => ({ kind: "foreign-path", resource: "chat", waitsOn: ["WS2", "WS5"], ...extra });
const own = (resource: Resource, waitsOn: GateName[] = ["WS2"], extra: Partial<Base> & { body?: unknown } = {}): IsolationCase => ({ kind: "own-scope", resource, waitsOn, ...extra });

/** The values for a pattern's dynamic segments, B's ids where they are ids. */
export function pathValues(pattern: string, ids: ForeignIds): Record<string, string | string[]> {
	const v: Record<string, string | string[]> = {};
	if (pattern.startsWith("/api/chats/")) v.id = ids.chatId;
	if (pattern.startsWith("/api/graph/nodes/")) v.id = ids.nodeId;
	if (pattern.startsWith("/api/graph/sources/folders/")) v.id = ids.folderId;
	if (pattern.startsWith("/api/themes/")) v.id = ids.themeId;
	if (pattern.startsWith("/api/plugins/")) v.id = ids.pluginId;
	if (pattern.startsWith("/api/keys/")) v.id = "OPENAI_API_KEY";
	v.threadId = ids.threadId;
	v.snapshotId = ids.snapshotId;
	v.section = "appearance";
	v.segment = ["teacher"];
	v.file = ["index.js"];
	v.all = ["get-session"];
	return v;
}

export const ROUTE_CASES: Record<string, RouteCases> = {
	"/api/activity": { methods: { GET: own("activity", ["WS2", "WS5"]) } },
	"/api/activity/abort": {
		methods: {
			POST: {
				kind: "foreign-body",
				resource: "job",
				waitsOn: ["WS2", "WS5"],
				bodies: (ids) => [
					{ kind: "job", id: ids.jobId },
					{ kind: "turn", id: ids.chatId },
					{ kind: "extraction", id: ids.chatId },
					{ kind: "plugin-worker", id: ids.jobId },
				],
			},
		},
	},
	"/api/chat": { methods: { POST: { kind: "foreign-body", resource: "chat", waitsOn: ["WS2", "WS4", "WS5"], bodies: (ids) => [{ chatId: ids.chatId, input: { type: "text", text: "A writes into B's chat" } }] } } },
	"/api/chats": { methods: { GET: own("chat"), POST: own("chat", ["WS2"], { body: { title: "A's own chat" } }) } },
	"/api/chats/[id]": { methods: { GET: chat(), PUT: chat(), DELETE: chat() } },
	"/api/chats/[id]/artifact-ui": { methods: { POST: chat() } },
	"/api/chats/[id]/dismiss": { methods: { POST: chat() } },
	"/api/chats/[id]/images/[snapshotId]": { methods: { GET: { kind: "foreign-path", resource: "image", waitsOn: ["WS2", "WS6"] } } },
	"/api/chats/[id]/markdown": { methods: { GET: chat() } },
	"/api/chats/[id]/settings": { methods: { PUT: chat() } },
	"/api/chats/[id]/side-chats": { methods: { GET: chat({ resource: "side-chat" }), POST: chat({ resource: "side-chat" }) } },
	"/api/chats/[id]/side-chats/[threadId]": { methods: { GET: chat({ resource: "side-chat" }), PATCH: chat({ resource: "side-chat" }) } },
	"/api/chats/[id]/side-chats/[threadId]/stop": { methods: { POST: chat({ resource: "side-chat" }) } },
	"/api/chats/[id]/steer": { methods: { POST: chat() } },
	"/api/chats/[id]/stream": { methods: { GET: { kind: "stream", foreign: true, resource: "chat", waitsOn: ["WS2", "WS5"] } } },
	"/api/claude-code": { methods: { GET: { kind: "hosted-off", resource: "model", owner: "WS7", note: "Claude Code CLI is out of web v1 (PLAN)" } } },
	"/api/custom-provider": {
		methods: {
			GET: own("custom-provider", ["WS2", "WS4"]),
			POST: own("custom-provider", ["WS2", "WS4"]),
			PATCH: own("custom-provider", ["WS2", "WS4"]),
			DELETE: own("custom-provider", ["WS2", "WS4"]),
		},
	},
	"/api/events": { methods: { GET: { kind: "stream", foreign: false, resource: "events", waitsOn: ["WS5"] } } },
	"/api/graph": { methods: { GET: own("graph") } },
	"/api/graph/costs": { methods: { GET: own("graph") } },
	"/api/graph/coverage/extract": { methods: { POST: { kind: "foreign-body", resource: "graph", waitsOn: ["WS2", "WS4", "WS5"], bodies: (ids) => [{ chatId: ids.chatId }] } } },
	"/api/graph/import": { methods: { POST: own("graph", ["WS2", "WS6"]) } },
	"/api/graph/nodes/[id]": { methods: { DELETE: { kind: "foreign-path", resource: "graph", waitsOn: ["WS2"] } } },
	"/api/graph/positions": { methods: { PUT: own("graph") } },
	"/api/graph/render-settings": { methods: { GET: own("graph"), PUT: own("graph") } },
	"/api/graph/sources": { methods: { GET: own("source"), POST: own("source"), DELETE: own("source") } },
	"/api/graph/sources/folders/[id]": { methods: { DELETE: { kind: "foreign-path", resource: "source", waitsOn: ["WS2"] } } },
	"/api/graph/status": { methods: { GET: own("graph", ["WS2", "WS5"]) } },
	"/api/jobs": { methods: { GET: { kind: "foreign-query", resource: "job", waitsOn: ["WS2", "WS5"], query: (ids) => ({ chatId: ids.chatId }) } } },
	"/api/keys": { methods: { GET: own("key", ["WS4"]) } },
	"/api/keys/[id]": {
		methods: {
			PUT: own("key", ["WS4"], { note: "the id is a key name, not a foreign id: A's PUT must not change B's key", body: { value: "sk-e2e-a-0000000000000000" } }),
			DELETE: own("key", ["WS4"], { note: "A's DELETE must not delete B's key" }),
		},
	},
	"/api/models": { methods: { GET: own("model", ["WS4"]), POST: own("model", ["WS4"]) } },
	"/api/plugins": { methods: { GET: own("plugin", ["WS5", "WS6"]), POST: own("plugin", ["WS5", "WS6"]) } },
	"/api/plugins/[id]": { methods: { PUT: own("plugin", ["WS5", "WS6"], { note: "enabling a plugin for A must not enable it for B" }) } },
	"/api/plugins/[id]/assets/[...file]": { methods: { GET: { kind: "shared-static", resource: "plugin", waitsOn: ["WS5"], note: "core plugin bundles are the same for every user" } } },
	"/api/plugins/[id]/call": { methods: { POST: own("plugin", ["WS5", "WS6"], { note: "plugin backend data dir is per user (WS6)" }) } },
	"/api/plugins/[id]/documents/markdown": { methods: { "*": own("plugin", ["WS5", "WS6"], { note: "plugin documents live in the per-user plugin data dir" }) } },
	"/api/search": { methods: { GET: own("search") } },
	"/api/settings": { methods: { GET: own("settings") } },
	"/api/settings/[section]": { methods: { PUT: own("settings") } },
	"/api/settings/prompts": { methods: { GET: own("prompt") } },
	"/api/settings/prompts/[...segment]": { methods: { PUT: own("prompt", ["WS2"], { body: { text: "A's override" } }), DELETE: own("prompt") } },
	"/api/stt/token": { methods: { GET: own("stt", ["WS4"], { note: "mints from A's Deepgram key, never B's or a shared one" }) } },
	"/api/subscriptions": { methods: { GET: own("subscription", ["WS4", "WS7"]), POST: own("subscription", ["WS4", "WS7"]) } },
	"/api/subscriptions/browser": { methods: { GET: own("subscription", ["WS4", "WS7"]), POST: own("subscription", ["WS4", "WS7"]) } },
	"/api/themes": { methods: { GET: own("theme"), POST: own("theme") } },
	"/api/themes/[id]": { methods: { DELETE: { kind: "foreign-path", resource: "theme", waitsOn: ["WS2"] } } },

	// Routes the product streams will add (PLAN). Classified ahead of time.
	"/api/auth/[...all]": { pending: "WS1", methods: { "*": { kind: "exempt", resource: "auth", reason: "Better Auth: sign-in, callback, session; covered by auth-security" } } },
	"/api/healthz": { pending: "WS3", methods: { "*": { kind: "exempt", resource: "health", reason: "Fly health check, no user data" } } },
	"/api/uploads/presign": { pending: "WS6", methods: { "*": own("upload", ["WS6"]) } },
	"/api/uploads/finalize": { pending: "WS6", methods: { "*": { kind: "foreign-body", resource: "upload", waitsOn: ["WS6"], bodies: (ids) => [{ uploadId: ids.uploadId }] } } },
	"/api/account/export": { pending: "WS11", methods: { "*": own("account", ["WS11"]) } },
	"/api/account/delete": { pending: "WS11", methods: { "*": own("account", ["WS11"], { note: "deletes A only; B's rows and objects untouched" }) } },
};

/** The case for one route + method, or undefined if unclassified. */
export function caseFor(pattern: string, method: HttpMethod): IsolationCase | undefined {
	const entry = ROUTE_CASES[pattern];
	return entry?.methods[method] ?? entry?.methods["*"];
}
