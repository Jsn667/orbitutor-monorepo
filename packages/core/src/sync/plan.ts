/**
 * The plan of a synced lesson (ADR 0005, section 2). A hostile device can send
 * many large plans with a fault at the end. Thus each check here is linear.
 */
import type { PlanEdge, PlanTree } from "../contracts/plan.ts";
import type { LhMessage } from "../native-messages.ts";
import { SYNC_LIMITS } from "./limits.ts";

/** The plan of the last good `plan_init` result in the messages, or null. */
export function planOf(messages: readonly LhMessage[]): PlanTree | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role !== "toolResult" || m.toolName !== "plan_init" || m.isError) continue;
		const tree = planFrom((m.details as { tree?: unknown } | null | undefined)?.tree);
		if (tree) return tree;
	}
	return null;
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** A checked copy of a plan, or null. It has the same rules as `createTree` of `plan-tree.ts`. */
export function planFrom(raw: unknown): PlanTree | null {
	const { nodes, edges } = (raw ?? {}) as { nodes?: unknown; edges?: unknown };
	if (!Array.isArray(nodes) || !Array.isArray(edges)) return null;
	if (nodes.length > SYNC_LIMITS.planSteps || edges.length > SYNC_LIMITS.planEdges) return null;
	const steps: PlanTree["nodes"] = [];
	const next = new Map<string, string[]>();
	for (const node of nodes) {
		const { id, title, summary } = (node ?? {}) as Record<string, unknown>;
		if (!isText(id) || !isText(title) || next.has(id) || (summary !== undefined && typeof summary !== "string")) return null;
		next.set(id, []);
		steps.push({ id, title, ...(summary === undefined ? {} : { summary }) });
	}
	const links: PlanEdge[] = [];
	const seen = new Set<string>();
	for (const edge of edges) {
		const { from, to } = (edge ?? {}) as Record<string, unknown>;
		if (typeof from !== "string" || typeof to !== "string" || !next.has(from) || !next.has(to)) return null;
		const key = JSON.stringify([from, to]);
		if (seen.has(key)) return null;
		seen.add(key);
		next.get(from)!.push(to);
		links.push({ from, to });
	}
	return hasCircle(next) ? null : { nodes: steps, edges: links, version: 1 };
}

/** Takes away each step with no step before it. The steps in a circle stay. */
function hasCircle(next: ReadonlyMap<string, readonly string[]>): boolean {
	const before = new Map([...next.keys()].map((id) => [id, 0]));
	for (const list of next.values()) for (const id of list) before.set(id, before.get(id)! + 1);
	const ready = [...next.keys()].filter((id) => before.get(id) === 0);
	for (const id of ready)
		for (const to of next.get(id)!) {
			before.set(to, before.get(to)! - 1);
			if (before.get(to) === 0) ready.push(to);
		}
	return ready.length < next.size;
}
