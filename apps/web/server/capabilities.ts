/**
 * Hosted capability gating (WS7, docs/web-app/PLAN.md "Web v1 scope" and
 * "Out of v1", plus the decisions log). One declarative table says which
 * product capabilities the web app offers; everything else here derives
 * from it:
 *
 * - `capabilityStates()`: the serializable map the root layout hands to the
 *   client (`components/capabilities.tsx`), so the UI hides or marks the
 *   matching entry points;
 * - `hostedRouteRefusal(pathname, method)`: the 404 for the out-of-scope
 *   parts of mounted API routes, called by `proxy.ts` (WS1) before any route
 *   code runs (an out-of-scope route of its own is simply not mounted:
 *   mounts.json);
 * - `assertHostedCapability(id)` / `hostedCapabilityOn(id)`: the guards at
 *   the entry functions behind those features (defence in depth: agent tools
 *   and other routes cannot reach them either).
 *
 * Pure: no `node:` import, no store access, so `proxy.ts` and the client
 * (types only) can import it.
 */
import type { CapabilityGate } from "@orbitutor/server/capabilities.ts";

/** "on": offered. "off": absent from the web app (hidden, routes 404).
 *  "coming-soon": absent today, shown disabled with "Coming soon". */
export type CapabilityState = "on" | "off" | "coming-soon";

export interface CapabilitySpec {
	/** State in the web app. */
	hosted: CapabilityState;
	/** The PLAN line that settles it. */
	why: string;
}

export const HOSTED_CAPABILITIES = {
	claudeCode: { hosted: "off", why: "Out of v1: Claude Code CLI provider" },
	chatgptSubscription: { hosted: "coming-soon", why: "Decisions log: ChatGPT subscription deferred, shown as \"Coming soon\"" },
	copilotSubscription: { hosted: "off", why: "Out of v1: Copilot subscription" },
	xaiSubscription: { hosted: "off", why: "Out of v1: xAI subscription" },
	communityPlugins: { hosted: "off", why: "Out of v1: community plugins from disk" },
	phoneGateway: { hosted: "off", why: "Out of v1: phone gateway" },
	autoUpdate: { hosted: "off", why: "Out of v1: auto-update" },
	corePlugins: { hosted: "on", why: "Web v1 scope: core plugins" },
	customEndpoint: { hosted: "on", why: "Web v1 scope: custom OpenAI-compatible endpoint (SSRF-hardened by WS4)" },
	demoBrowserChecks: { hosted: "on", why: "Web v1 scope: demo-builder browser checks (WS9)" },
	dictation: { hosted: "on", why: "Web v1 scope: Deepgram dictation (BYOK)" },
	trash: { hosted: "off", why: "ADR 0005: only the desktop has a Trash, so a delete is final here" },
} as const satisfies Record<string, CapabilitySpec>;

export type CapabilityId = keyof typeof HOSTED_CAPABILITIES;
export type CapabilityStates = Record<CapabilityId, CapabilityState>;

const IDS = Object.keys(HOSTED_CAPABILITIES) as CapabilityId[];

export function capabilityState(id: CapabilityId): CapabilityState {
	return HOSTED_CAPABILITIES[id].hosted;
}

/** The web app's map, plain JSON for a server → client prop. */
export function capabilityStates(): CapabilityStates {
	return Object.fromEntries(IDS.map((id) => [id, capabilityState(id)])) as CapabilityStates;
}

export function hostedCapabilityOn(id: CapabilityId): boolean {
	return capabilityState(id) === "on";
}

const ERROR_BRAND = Symbol.for("orbitutor.hosted-capability-error");
export class HostedCapabilityError extends Error {
	readonly capability: CapabilityId;
	constructor(capability: CapabilityId) {
		super(`${capability} is not available in the web app.`);
		this.name = "HostedCapabilityError";
		this.capability = capability;
		Object.defineProperty(this, ERROR_BRAND, { value: true });
	}
}
export function isHostedCapabilityError(error: unknown): error is HostedCapabilityError {
	return typeof error === "object" && error !== null && (error as Record<symbol, unknown>)[ERROR_BRAND] === true;
}

/** Entry-function guard: throws when the capability is not on. */
export function assertHostedCapability(id: CapabilityId): void {
	if (!hostedCapabilityOn(id)) throw new HostedCapabilityError(id);
}

const isCapabilityId = (id: string): id is CapabilityId => Object.hasOwn(HOSTED_CAPABILITIES, id);

/** The capability gate hooks.ts installs in the server package
 * (`configureCapabilityGate`, packages/server/HOOKS.md): the package's entry
 * functions ask this table. An id outside it is on. */
export const hostedCapabilityGate: CapabilityGate = {
	isOn: (id) => !isCapabilityId(id) || hostedCapabilityOn(id),
	refusal: (id) => new HostedCapabilityError(id as CapabilityId),
};

/** The out-of-scope part of a mounted API route. `file` is the route module
 *  that serves it (tests fail when it disappears); `methods` absent = every
 *  method. A route is refused while none of its capabilities is on. Routes
 *  that are out of scope as a whole (the desktop's Claude Code and
 *  subscription routes) are not in this app at all. */
export interface HostedRouteGate {
	pathname: string;
	file: string;
	methods?: readonly string[];
	capabilities: readonly CapabilityId[];
	why: string;
}

export const HOSTED_ROUTE_GATES: readonly HostedRouteGate[] = [
	{ pathname: "/api/settings/claudeCode", file: "app/api/settings/[section]/route.ts", capabilities: ["claudeCode"], why: "Claude Code opt-in switch (the claudeCode settings section)" },
	{ pathname: "/api/plugins", file: "app/api/plugins/route.ts", methods: ["POST"], capabilities: ["communityPlugins"], why: "Rescan of the community plugins directory (GET keeps listing core plugins)" },
];

/** Exact path segments, percent-decoded (Next decodes dynamic params, so
 *  `/api/settings/claude%43ode` reaches the claudeCode section). Null when
 *  the encoding is malformed. */
function normalize(pathname: string): string | null {
	try {
		const segments = pathname.split("/").map((segment) => decodeURIComponent(segment));
		const joined = segments.join("/");
		return joined.length > 1 && joined.endsWith("/") ? joined.replace(/\/+$/, "") : joined;
	} catch {
		return null;
	}
}

export function hostedRouteGate(pathname: string, method: string): HostedRouteGate | null {
	const path = normalize(pathname);
	if (path === null) return null;
	const verb = method.toUpperCase();
	return HOSTED_ROUTE_GATES.find((gate) => gate.pathname === path && (!gate.methods || gate.methods.includes(verb))) ?? null;
}

const REFUSAL_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** 404 JSON for an out-of-scope API route; null otherwise. */
export function hostedRouteRefusal(pathname: string, method: string): Response | null {
	const gate = hostedRouteGate(pathname, method);
	if (!gate || gate.capabilities.some(hostedCapabilityOn)) return null;
	return Response.json({ error: "Not available in the web app." }, { status: 404, headers: REFUSAL_HEADERS });
}
