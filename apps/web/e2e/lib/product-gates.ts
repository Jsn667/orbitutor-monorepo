/**
 * Which product streams have landed in the web app, read from the filesystem.
 *
 * A suite calls `waitsOn(test, "WS1", "WS3")` at the top of a describe:
 * while a stream's markers are missing, its tests are `test.fixme` with a
 * reason naming the stream. When the stream lands, the tests start running
 * by themselves (Wave 3 gate).
 *
 * Every product stream (WS0–WS11) first landed in apps/desktop; restructure
 * stream D2 moves the hosted code into apps/web. Markers are paths relative
 * to apps/web. Route and page files sit where their URL puts them. Module
 * markers that start with two stars and a slash match that file or folder name anywhere in
 * apps/web (outside node_modules, build output and e2e), so they do not
 * depend on how apps/web arranges its server code.
 */
import fs from "node:fs";
import path from "node:path";
import type { TestType } from "@playwright/test";
import { APP_ROOT } from "./route-inventory.ts";

interface Gate {
	why: string;
	files?: string[];
	/** [file, text] pairs that must be present. */
	contains?: Array<[string, string]>;
}

export const GATES = {
	WS0: { why: "hosted mode, user context and the migration runner", files: ["**/user-context.ts", "**/migrations"], contains: [["package.json", '"migrate"']] },
	WS1: { why: "Better Auth sign-in, sessions, CSRF and the hosted proxy", files: ["**/auth.ts", "**/auth-providers.ts", "app/api/auth/[...all]/route.ts", "app/sign-in/page.tsx"] },
	WS2: { why: "Postgres store adapters", files: ["**/pg"] },
	WS3: { why: "leases, fly-replay and /api/healthz", files: ["**/lease.ts", "**/shutdown.ts", "app/api/healthz/route.ts"] },
	WS4: { why: "per-user encrypted secrets and BYOK", files: ["**/crypto.ts"] },
	WS5: { why: "tenant isolation of in-process registries and events", contains: [["../../packages/core/src/events.ts", "configureEventScope"]] },
	WS6: { why: "R2 blobs and presigned uploads", files: ["**/blobs.ts", "app/api/uploads/presign/route.ts", "app/api/uploads/finalize/route.ts"] },
	WS7: { why: "hosted capability gating", files: ["**/capabilities.ts"] },
	WS10: { why: "the onboarding wizard (slice L7) and /chat/new", contains: [["../../packages/ui/src/components/onboarding/onboarding-wizard.tsx", "OnboardingHost"]] },
	WS11: { why: "account export and delete", files: ["app/api/account/export/route.ts", "app/api/account/delete/route.ts"] },
	/** The instances run one production build made for e2e (RESTRUCTURE.md). */
	E2EBUILD: { why: "the e2e build (`build:e2e`, ORBITUTOR_E2E_BUILD baked in by next.config.ts)", contains: [["package.json", '"build:e2e"'], ["next.config.ts", "ORBITUTOR_E2E_BUILD"]] },
} satisfies Record<string, Gate>;

export type GateName = keyof typeof GATES;

/** Folders an anywhere-marker never looks in. */
const SKIP = new Set(["node_modules", "e2e", "public", ".git"]);

function findAnywhere(root: string, name: string): boolean {
	const stack = [root];
	while (stack.length) {
		const dir = stack.pop()!;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (entry.name === name) return true;
			if (entry.isDirectory() && !SKIP.has(entry.name) && !entry.name.startsWith(".next")) stack.push(path.join(dir, entry.name));
		}
	}
	return false;
}

function present(root: string, marker: string): boolean {
	return marker.startsWith("**/") ? findAnywhere(root, marker.slice(3)) : fs.existsSync(path.join(root, marker));
}

export function missing(name: GateName, root = APP_ROOT): string[] {
	const gate: Gate = GATES[name];
	const out: string[] = [];
	for (const file of gate.files ?? []) if (!present(root, file)) out.push(file);
	for (const [file, text] of gate.contains ?? []) {
		const full = path.join(root, file);
		if (!fs.existsSync(full) || !fs.readFileSync(full, "utf8").includes(text)) out.push(`${file} ∌ ${text}`);
	}
	return out;
}

/** Reason text for the first unmet gate, or undefined when all landed. */
export function pendingReason(names: readonly GateName[]): string | undefined {
	const waits = names.filter((n) => missing(n).length > 0);
	if (!waits.length) return undefined;
	return `waits on ${waits.map((n) => `${n} (${GATES[n].why}; missing ${missing(n).join(", ")})`).join("; ")}`;
}

/** The gates the stack itself needs to boot, plus `names`. */
export function withStack(names: readonly GateName[] = []): GateName[] {
	return [...new Set<GateName>(["WS0", "WS1", "WS3", "E2EBUILD", ...names])];
}

/** Mark the enclosing describe's tests fixme until every named stream (and
 * what the stack needs to boot) has landed. Call it in a describe body, not
 * in a test, so fixtures (the stack) never start for a fixme test. */
export function waitsOn(test: TestType<any, any>, ...names: GateName[]) {
	const reason = pendingReason(withStack(names));
	test.fixme(reason !== undefined, reason ?? "");
}

/** Declare one test, or a fixme with the reason as annotation, for tests
 * generated in a loop with their own gates. */
export function gated<F extends (...args: any[]) => any>(test: TestType<any, any>, names: readonly GateName[], title: string, body: F) {
	const reason = pendingReason(withStack(names));
	if (reason) test.fixme(title, { annotation: { type: "fixme", description: reason } }, body);
	else test(title, body);
}
