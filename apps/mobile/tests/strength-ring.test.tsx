/**
 * The phone's strength ring (src/components/strength-ring.tsx) when the
 * level changes on a mounted ring, for example after a practice.
 */
import { render, screen } from "@testing-library/react-native";

import { StrengthRing } from "@/components/strength-ring";
import { PALETTES } from "@/lib/palette";
import type { PracticeStepView, StrengthLevel } from "@/lib/shared";

const view = (level: StrengthLevel): PracticeStepView => ({
	stepId: "a",
	level,
	completedAt: null,
	dueAt: "2026-12-22T00:00:00.000Z",
	sessions: 0,
});
type Node = { type: string; children: unknown[] };
/** The native track circle: the first circle of the ring. */
function track(): Node {
	const find = (node: Node): Node | undefined =>
		node.type === "RNSVGCircle"
			? node
			: node.children
					.filter((child): child is Node => typeof child === "object")
					.map(find)
					.find(Boolean);
	const circle = find(screen.getByTestId("ring") as unknown as Node);
	if (!circle) throw new Error("no circle");
	return circle;
}

it("draws a new track when the dashes go away: the native circle keeps old dashes", async () => {
	const ring = (level: StrengthLevel) => (
		<StrengthRing view={view(level)} c={PALETTES.light} testID="ring" />
	);
	await render(ring("new"));
	const dashed = track();
	await screen.rerender(ring("okay"));
	const solid = track();
	expect(solid === dashed).toBe(false);
	await screen.rerender(ring("strong"));
	expect(track() === solid).toBe(true);
});
