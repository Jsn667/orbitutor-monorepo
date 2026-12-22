/**
 * The strength ring of one complete plan step (slice L1), as the desktop
 * draws it: the Plan sheet rows and the step card (slice L2) use it.
 */
import Svg, { Circle } from "react-native-svg";

import type { PracticeStepView, StrengthLevel } from "@/lib/shared";
import type { Palette } from "./ui";

/** The filled part of the ring for each level (as the desktop ring). */
const RING_ARC: Record<StrengthLevel, number> = { new: 0, weak: 1 / 3, okay: 2 / 3, strong: 1 };
const RING_R = 7;
const RING_W = 2.5;
const RING_C = 2 * Math.PI * RING_R;

function ringColor(level: StrengthLevel, c: Palette): string {
	return { new: c.muted, weak: c.warning, okay: c.primary, strong: c.ok }[level];
}

export function StrengthRing({
	view,
	c,
	testID = `plan-step-ring-${view.stepId}`,
}: {
	view: Pick<PracticeStepView, "stepId" | "level">;
	c: Palette;
	testID?: string;
}) {
	const arc = RING_ARC[view.level];
	const size = 2 * (RING_R + RING_W);
	return (
		<Svg
			width={size}
			height={size}
			viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`}
			testID={testID}
		>
			<Circle
				// A new circle: react-native-svg keeps the dashes of a mounted one.
				key={view.level === "new" ? "dashed" : "solid"}
				r={RING_R}
				fill="none"
				stroke={view.level === "new" ? c.muted : c.line}
				strokeWidth={RING_W}
				strokeDasharray={view.level === "new" ? "3 2.5" : undefined}
			/>
			{arc > 0 ? (
				<Circle
					r={RING_R}
					fill="none"
					stroke={ringColor(view.level, c)}
					strokeWidth={RING_W}
					strokeDasharray={`${arc * RING_C} ${RING_C}`}
					rotation={-90}
				/>
			) : null}
		</Svg>
	);
}
