/**
 * Which product streams have landed, read from the filesystem.
 *
 * A suite calls `waitsOn(test, "WS1", "WS3")` at the top of a describe:
 * while a stream's marker files are missing, its tests are `test.fixme`
 * with a reason naming the stream. When the stream lands, the tests start
 * running by themselves (Wave 3 gate). Markers are the files PLAN.md says
 * each stream owns, or a string a stream must add to an existing file.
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
	WS0: { why: "hosted mode, user context and the migration runner", files: ["src/server/hosted/mode.ts", "src/server/hosted/user-context.ts", "db/migrations"], contains: [["package.json", '"hosted:migrate"']] },
	WS1: { why: "Better Auth sign-in, sessions, CSRF and the hosted proxy", files: ["src/server/hosted/auth.ts", "src/server/hosted/auth-providers.ts", "app/api/auth/[...all]/route.ts", "app/sign-in/page.tsx"] },
	WS2: { why: "Postgres store adapters", files: ["src/store/pg"] },
	WS3: { why: "leases, fly-replay and /api/healthz", files: ["src/server/hosted/lease.ts", "src/server/hosted/shutdown.ts", "app/api/healthz/route.ts"] },
	WS4: { why: "per-user encrypted secrets and BYOK", files: ["src/server/hosted/crypto.ts"] },
	WS5: { why: "tenant isolation of in-process registries and events", contains: [["../../packages/core/src/events.ts", "configureEventScope"]] },
	WS6: { why: "R2 blobs and presigned uploads", files: ["src/server/hosted/blobs.ts", "app/api/uploads/presign/route.ts", "app/api/uploads/finalize/route.ts"] },
	WS7: { why: "hosted capability gating", files: ["src/server/hosted/capabilities.ts"] },
	WS10: { why: "hosted onboarding and /chat/new", files: ["../../packages/ui/src/components/hosted/onboarding.tsx"] },
	WS11: { why: "account export and delete", files: ["app/api/account/export/route.ts", "app/api/account/delete/route.ts"] },
	/** Two `next dev` instances need their own dist dirs (contracts.ts). */
	DISTDIR: { why: "next.config.ts honouring ORBITUTOR_NEXT_DIST_DIR (two dev instances; WS0 or WS12)", contains: [["next.config.ts", "ORBITUTOR_NEXT_DIST_DIR"]] },
} satisfies Record<string, Gate>;

export type GateName = keyof typeof GATES;

export function missing(name: GateName, root = APP_ROOT): string[] {
	const gate: Gate = GATES[name];
	const out: string[] = [];
	for (const file of gate.files ?? []) if (!fs.existsSync(path.join(root, file))) out.push(file);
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
	return [...new Set<GateName>(["WS0", "WS1", "WS3", "DISTDIR", ...names])];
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
