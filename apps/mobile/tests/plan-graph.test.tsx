/**
 * Issue 05 slice E: the plan graph (docs/ISSUES.md, issue 05). The one-color
 * block in the transcript, the graph with statuses in the Plan sheet, the
 * scale for the phone width, and error state 14.
 */
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as ReactNative from "react-native";
import { Text } from "react-native";
import {
	GestureHandlerRootView,
	usePanGesture,
	usePinchGesture,
	useTapGesture,
} from "react-native-gesture-handler";

import { PlanBlock, PlanGraph, PlanSheetGraph } from "@/components/plan-graph";
import { PlanSheet } from "@/components/plan-sheet";
import type { PlanStep, StepStatus } from "@/lib/plan";
import {
	MAX_SCALE,
	MAX_ZOOM,
	SHEET_GRAPH_MAX_H,
	canPan,
	fitViewport,
	panViewport,
	pinchViewport,
	viewWindow,
	graphStatus,
	planGraph,
	sheetGraphFit,
	sheetGraphMaxHeight,
	type PlanGraphData,
} from "@/lib/plan-graph";
import { GLOW_REACH, GRAPH_PAD, LINE_H, type PlanTree } from "@/lib/shared";

// The sheet is not in a navigator here: no focus event comes.
jest.mock("expo-router", () => ({ router: { push: () => {} }, useFocusEffect: () => {} }));

// The gesture tests read the config of the latest render.
jest.mock("react-native-gesture-handler", () => {
	const actual = jest.requireActual("react-native-gesture-handler");
	return {
		...actual,
		usePanGesture: jest.fn((config) => actual.usePanGesture(config)),
		usePinchGesture: jest.fn((config) => actual.usePinchGesture(config)),
		useTapGesture: jest.fn((config) => actual.useTapGesture(config)),
	};
});

// Error state 14: a test can make the shared layout throw.
let mockLayoutThrows = false;
jest.mock("@/lib/shared", () => {
	const actual = jest.requireActual("@/lib/shared");
	return {
		...actual,
		blockLayout: (...args: unknown[]) => {
			if (mockLayoutThrows) throw new Error("dagre failed");
			return actual.blockLayout(...args);
		},
	};
});
afterEach(() => {
	mockLayoutThrows = false;
});

const tree = (nodes: [string, string][], edges: [string, string][]): PlanTree => ({
	version: 1,
	nodes: nodes.map(([id, title]) => ({ id, title })) as PlanTree["nodes"],
	edges: edges.map(([from, to]) => ({ from, to })) as PlanTree["edges"],
});

const TIDES = tree(
	[
		["gravity", "Gravity and distance"],
		["pull", "Uneven pull"],
		["turn", "Earth turns"],
		["bulges", "Two bulges"],
		["tides", "Two tides a day"],
	],
	[
		["gravity", "pull"],
		["gravity", "turn"],
		["pull", "bulges"],
		["bulges", "tides"],
		["turn", "tides"],
	],
);

const STATUSES = new Map<string, StepStatus>([
	["gravity", "done"],
	["pull", "done"],
	["bulges", "current"],
	["turn", "upcoming"],
	["tides", "upcoming"],
]);

function graph(t: PlanTree, pad?: number): PlanGraphData {
	const data = planGraph(t, pad);
	if (!data) throw new Error("no graph");
	return data;
}

/** Sends a layout event with this width to the view with this test id. */
async function layout(testID: string, width: number) {
	await fireEvent(screen.getByTestId(testID), "layout", {
		nativeEvent: { layout: { x: 0, y: 0, width, height: 100 } },
	});
}

describe("planGraph", () => {
	it("gives one box for each step and one path for each edge", async () => {
		const data = graph(TIDES);
		expect(data.boxes.map((b) => b.id).sort()).toEqual(
			["bulges", "gravity", "pull", "tides", "turn"].sort(),
		);
		expect(data.edges.map((e) => `${e.from}->${e.to}`).sort()).toEqual(
			["bulges->tides", "gravity->pull", "gravity->turn", "pull->bulges", "turn->tides"].sort(),
		);
		for (const e of data.edges) expect(e.d).toMatch(/^M/);
		// Top to bottom: a prerequisite is above the step that needs it.
		const y = new Map(data.boxes.map((b) => [b.id, b.y]));
		expect(y.get("gravity")!).toBeLessThan(y.get("pull")!);
		expect(y.get("bulges")!).toBeLessThan(y.get("tides")!);
	});

	it("wraps a long title and puts one baseline on each line", async () => {
		const data = graph(tree([["a", "How the Moon and the Sun pull together at spring tide"]], []));
		const box = data.boxes[0]!;
		expect(box.lines.length).toBeGreaterThan(1);
		expect(box.baselines).toHaveLength(box.lines.length);
		expect(box.baselines[1]! - box.baselines[0]!).toBe(LINE_H);
	});

	it("pads the view: more for the sheet, where the glow must fit", async () => {
		const block = graph(TIDES, GRAPH_PAD);
		const sheet = graph(TIDES, GLOW_REACH);
		expect(sheet.view.w - block.view.w).toBe(2 * (GLOW_REACH - GRAPH_PAD));
		expect(block.view.x).toBe(-GRAPH_PAD);
	});

	describe("error state 14", () => {
		it("draws no edge to a step that is not in the plan", async () => {
			const data = graph(tree([["a", "One"]], [["a", "ghost"]]));
			expect(data.boxes).toHaveLength(1);
			expect(data.edges).toHaveLength(0);
		});

		it("draws each step of a cycle one time", async () => {
			const data = graph(
				tree(
					[
						["a", "One"],
						["b", "Two"],
					],
					[
						["a", "b"],
						["b", "a"],
					],
				),
			);
			expect(data.boxes.map((b) => b.id).sort()).toEqual(["a", "b"]);
			expect(data.edges.length).toBeLessThanOrEqual(2);
		});

		it("keeps the first of a repeated step id, and drops self and repeated edges", async () => {
			const data = graph(
				tree(
					[
						["a", "First"],
						["a", "Second"],
						["b", "Two"],
					],
					[
						["a", "a"],
						["a", "b"],
						["a", "b"],
					],
				),
			);
			expect(data.boxes.map((b) => b.lines.join(" "))).toEqual(["First", "Two"]);
			expect(data.edges).toHaveLength(1);
		});

		it("gives null for a plan with no steps", async () => {
			expect(planGraph(tree([], []))).toBeNull();
		});

		it("gives null when the layout throws", async () => {
			mockLayoutThrows = true;
			{
				expect(planGraph(TIDES)).toBeNull();
			}
		});
	});
});

describe("PlanGraph", () => {
	it("draws the one-color block: no glow, every arrow strong", async () => {
		await render(<PlanGraph data={graph(TIDES)} scale={1} />);
		expect(screen.queryByTestId("plan-glow")).toBeNull();
		const strokes = new Set(
			graph(TIDES).edges.map((e) =>
				JSON.stringify(screen.getByTestId(`plan-edge-${e.from}-${e.to}`).props.stroke),
			),
		);
		expect(strokes.size).toBe(1);
		expect(screen.getByTestId("plan-node-gravity")).toBeTruthy();
	});

	it("draws the statuses: a glow on the current step, gray arrows at upcoming steps", async () => {
		const data = graph(TIDES, GLOW_REACH);
		await render(
			<PlanGraph
				data={data}
				scale={1}
				statusOf={(id) => graphStatus(STATUSES.get(id) ?? "upcoming")}
			/>,
		);
		expect(screen.getAllByTestId("plan-glow")).toHaveLength(1);
		const stroke = (from: string, to: string) =>
			JSON.stringify(screen.getByTestId(`plan-edge-${from}-${to}`).props.stroke);
		// Both ends visited or current: strong. One end upcoming: gray.
		expect(stroke("gravity", "pull")).toBe(stroke("pull", "bulges"));
		expect(stroke("gravity", "turn")).not.toBe(stroke("gravity", "pull"));
		expect(stroke("bulges", "tides")).toBe(stroke("gravity", "turn"));
	});

	it("draws again with the dark colors when the mode changes (error state 16)", async () => {
		const scheme = jest.spyOn(ReactNative, "useColorScheme").mockReturnValue("light");
		// The box of a step: its first child is the Rect with the fill.
		const boxFill = () =>
			JSON.stringify(
				(
					screen.getByTestId("plan-node-gravity").props.children as { props: { fill: unknown } }[]
				)[0]?.props.fill,
			);
		await render(<PlanGraph data={graph(TIDES)} scale={1} />);
		const light = boxFill();
		scheme.mockReturnValue("dark");
		await render(<PlanGraph data={graph(TIDES)} scale={1} />);
		expect(boxFill()).not.toBe(light);
		scheme.mockRestore();
	});

	it("draws no glow when no step is current", async () => {
		await render(<PlanGraph data={graph(TIDES)} scale={1} statusOf={() => "visited"} />);
		expect(screen.queryByTestId("plan-glow")).toBeNull();
	});
});

describe("PlanBlock (the transcript row)", () => {
	it("draws the graph and opens the plan on a tap", async () => {
		const onOpen = jest.fn();
		await render(
			<PlanBlock
				id="p1"
				tree={TIDES}
				label="Lesson plan, 5 steps. Open the plan."
				onOpen={onOpen}
				fallback={<Text>card</Text>}
			/>,
		);
		await layout("plan-block-p1", 343);
		expect(screen.getByLabelText("Lesson plan, 5 steps. Open the plan.")).toBeTruthy();
		expect(screen.getByTestId("plan-node-tides")).toBeTruthy();
		expect(screen.queryByText("card")).toBeNull();
		await fireEvent.press(screen.getByTestId("plan-p1"));
		expect(onOpen).toHaveBeenCalledTimes(1);
	});

	it("shows the text card when the layout fails (error state 14)", async () => {
		mockLayoutThrows = true;
		{
			await render(
				<PlanBlock
					id="p1"
					tree={TIDES}
					label="x"
					onOpen={jest.fn()}
					fallback={<Text>card</Text>}
				/>,
			);
			expect(screen.getByText("card")).toBeTruthy();
			expect(screen.queryByTestId("plan-block-p1")).toBeNull();
		}
	});

	it("W10. fits a wide graph to the width", async () => {
		const wide = tree(
			[
				["root", "Start"],
				...Array.from({ length: 10 }, (_, i): [string, string] => [`s${i}`, `Step ${i + 1}`]),
			],
			Array.from({ length: 10 }, (_, i): [string, string] => ["root", `s${i}`]),
		);
		await render(<PlanBlock id="w" tree={wide} label="x" onOpen={jest.fn()} fallback={null} />);
		await layout("plan-block-w", 343);
		const data = graph(wide);
		expect(data.view.w).toBeGreaterThan(343);
		const svg = screen.getByTestId("plan-svg-w");
		expect(Number(svg.props.width ?? svg.props.bbWidth)).toBeCloseTo(343);
	});
});

describe("PlanSheet with the graph", () => {
	const steps: PlanStep[] = [
		{ id: "gravity", title: "Gravity and distance", depth: 0, status: "done" },
		{ id: "pull", title: "Uneven pull", depth: 1, status: "done" },
		{ id: "turn", title: "Earth turns", depth: 1, status: "upcoming" },
		{ id: "bulges", title: "Two bulges", depth: 2, status: "current" },
		{ id: "tides", title: "Two tides a day", depth: 3, status: "upcoming" },
	];

	it("shows the graph with the statuses above the list, with pinch zoom", async () => {
		await render(<PlanSheet visible steps={steps} tree={TIDES} onClose={jest.fn()} />);
		expect(screen.getByTestId("plan-graph")).toBeTruthy();
		// The frame shows the whole graph at the start (the fit).
		await layout("plan-graph", 343);
		const data = graph(TIDES, GLOW_REACH);
		const svg = screen.getByTestId("plan-graph-svg");
		// react-native-svg passes the viewBox as minX, minY, vbWidth and vbHeight.
		const { minX: x, minY: y, vbWidth: w } = svg.props as Record<string, number>;
		expect(w).toBeGreaterThanOrEqual(data.view.w - 0.01);
		expect(x).toBeLessThanOrEqual(data.view.x + 0.01);
		expect(y).toBeLessThanOrEqual(data.view.y + 0.01);
		expect(screen.getByText("Pinch or double-tap to zoom. Drag to move.")).toBeTruthy();
		expect(screen.getAllByTestId("plan-glow")).toHaveLength(1);
		expect(screen.getByTestId("plan-step-status-bulges")).toHaveTextContent("Now");
		expect(
			screen.getByLabelText("Plan diagram, 5 steps. The list below has each step and its status."),
		).toBeTruthy();
	});

	it("shows only the list when the layout fails (error state 14)", async () => {
		mockLayoutThrows = true;
		{
			await render(<PlanSheet visible steps={steps} tree={TIDES} onClose={jest.fn()} />);
			expect(screen.queryByTestId("plan-graph")).toBeNull();
			expect(screen.getByTestId("plan-step-status-bulges")).toHaveTextContent("Now");
		}
	});

	it("PlanSheetGraph treats a step with no status as upcoming", async () => {
		await render(
			<GestureHandlerRootView>
				<PlanSheetGraph tree={TIDES} statuses={new Map()} />
			</GestureHandlerRootView>,
		);
		expect(screen.queryByTestId("plan-glow")).toBeNull();
	});
});

describe("pinch zoom and drag (the desktop popup rules, as a viewBox window)", () => {
	const view = { x: 0, y: 0, w: 400, h: 200 };
	const frame = { w: 200, h: 100 };
	const base = 0.5; // the fit: 400 units in 200 points

	it("starts at the fit: the window is the whole graph", () => {
		const vp = fitViewport(view, frame, base);
		expect(vp.zoom).toBe(1);
		expect(viewWindow(frame, base, vp)).toEqual({ x: 0, y: 0, w: 400, h: 200 });
		expect(canPan(view, frame, base, vp)).toBe(false);
	});

	it("centers a graph that is smaller than the frame", () => {
		const vp = fitViewport({ x: 0, y: 0, w: 100, h: 200 }, frame, base);
		expect(vp.x).toBe(-150);
	});

	it("zooms around the point between the fingers", () => {
		const vp = pinchViewport(view, frame, base, fitViewport(view, frame, base), 2, {
			x: 100,
			y: 50,
		});
		expect(vp.zoom).toBe(2);
		// The graph point under the focus (200, 100) stays under it.
		const w = viewWindow(frame, base, vp);
		expect(w.x + 100 / (base * vp.zoom)).toBeCloseTo(200);
		expect(w.y + 50 / (base * vp.zoom)).toBeCloseTo(100);
		expect(canPan(view, frame, base, vp)).toBe(true);
	});

	it("stays between the fit and the largest zoom", () => {
		const start = fitViewport(view, frame, base);
		expect(pinchViewport(view, frame, base, start, 0.2, { x: 0, y: 0 }).zoom).toBe(1);
		expect(pinchViewport(view, frame, base, start, 100, { x: 0, y: 0 }).zoom).toBe(MAX_ZOOM);
		expect(pinchViewport(view, frame, base, start, Number.NaN, { x: 0, y: 0 })).toEqual(start);
	});

	it("drags with the finger, and stops at the edges of the graph", () => {
		const zoomed = pinchViewport(view, frame, base, fitViewport(view, frame, base), 2, {
			x: 0,
			y: 0,
		});
		const moved = panViewport(view, frame, base, zoomed, -50, 0);
		expect(moved.x).toBeCloseTo(zoomed.x + 50);
		const far = panViewport(view, frame, base, zoomed, -10000, -10000);
		const w = viewWindow(frame, base, far);
		expect(w.x + w.w).toBeCloseTo(400);
		expect(w.y + w.h).toBeCloseTo(200);
		const back = panViewport(view, frame, base, far, 10000, 10000);
		expect(back.x).toBe(0);
		expect(back.y).toBe(0);
	});

	it("lets a graph wider than the frame be dragged at zoom 1", () => {
		const wide = { x: 0, y: 0, w: 1000, h: 100 };
		const vp = fitViewport(wide, { w: 343, h: 91 }, 0.9);
		expect(canPan(wide, { w: 343, h: 91 }, 0.9, vp)).toBe(true);
	});
});

// The owner's phone check (2026-12-22): a wide plan was cut at the right
// edge of the Plan sheet, because the sheet kept the 10 pt text minimum and
// the zoom could not go under it. The sheet now opens at the fit of the
// whole graph, and the pinch can zoom in until the text is readable.
describe("the Plan sheet graph opens at the fit of the whole graph", () => {
	/** A chain of `n` steps (a tall plan). */
	const chain = (n: number): PlanTree =>
		tree(
			Array.from({ length: n }, (_, i) => [`s${i}`, `Step ${i + 1}: the idea of part ${i + 1}`]),
			Array.from({ length: n - 1 }, (_, i) => [`s${i}`, `s${i + 1}`]),
		);
	/** One start step with `n` branches that join again (a wide plan). */
	const fan = (n: number): PlanTree =>
		tree(
			[
				["root", "What a signal is"],
				...Array.from({ length: n }, (_, i): [string, string] => [
					`b${i}`,
					`No response is a part of branch ${i + 1}`,
				]),
				["end", "Two noise numbers"],
			],
			[
				...Array.from({ length: n }, (_, i): [string, string] => ["root", `b${i}`]),
				...Array.from({ length: n }, (_, i): [string, string] => [`b${i}`, "end"]),
			],
		);
	const PLANS: [string, PlanTree][] = [
		["small", TIDES],
		["wide (5 branches)", fan(5)],
		["wide (13 branches)", fan(13)],
		["tall (15 steps)", chain(15)],
	];
	// The inside of the frame on a narrow phone, an iPhone SE (375 pt) and an
	// iPhone Pro Max (440 pt): the screen without the list padding and the border.
	const WIDTHS = [295, 341, 406];
	/** The layout event has the outer width, with the 1 pt border at each side. */
	const frameWidth = (inner: number) => layout("plan-graph", inner + 2);

	describe.each(PLANS)("sheetGraphFit: a %s plan", (_, t) => {
		const data = graph(t, GLOW_REACH);
		it.each(WIDTHS)("puts the whole graph in a frame %d points wide", (width) => {
			const fit = sheetGraphFit(data.view, width, SHEET_GRAPH_MAX_H);
			expect(fit.frame.w).toBe(width);
			expect(fit.frame.h).toBeLessThanOrEqual(SHEET_GRAPH_MAX_H);
			expect(data.view.w * fit.base).toBeLessThanOrEqual(fit.frame.w + 0.01);
			expect(data.view.h * fit.base).toBeLessThanOrEqual(fit.frame.h + 0.01);
			expect(fit.base).toBeLessThanOrEqual(MAX_SCALE);
			// The pinch can always zoom in to the reading text size.
			expect(fit.base * fit.maxZoom).toBeGreaterThanOrEqual(MAX_SCALE - 1e-9);
			expect(fit.maxZoom).toBeGreaterThanOrEqual(MAX_ZOOM);
			// The start window shows the whole graph.
			const w = viewWindow(fit.frame, fit.base, fitViewport(data.view, fit.frame, fit.base));
			expect(w.x).toBeLessThanOrEqual(data.view.x + 0.01);
			expect(w.y).toBeLessThanOrEqual(data.view.y + 0.01);
			expect(w.x + w.w).toBeGreaterThanOrEqual(data.view.x + data.view.w - 0.01);
			expect(w.y + w.h).toBeGreaterThanOrEqual(data.view.y + data.view.h - 0.01);
		});
	});

	it("keeps a small plan at the reading text size, with a frame as tall as the graph", () => {
		const data = graph(TIDES, GLOW_REACH);
		const fit = sheetGraphFit({ ...data.view, w: 100, h: 50 }, 343, SHEET_GRAPH_MAX_H);
		expect(fit.base).toBe(MAX_SCALE);
		expect(fit.frame.h).toBe(Math.ceil(50 * MAX_SCALE));
	});

	it("lets the frame grow with the screen, but never under the base height", () => {
		expect(sheetGraphMaxHeight(667)).toBe(SHEET_GRAPH_MAX_H);
		expect(sheetGraphMaxHeight(956)).toBe(573);
		expect(sheetGraphMaxHeight(320)).toBe(SHEET_GRAPH_MAX_H);
		// A tall plan then gets larger text on a tall phone.
		const { view } = graph(chain(8), GLOW_REACH);
		const se = sheetGraphFit(view, 341, sheetGraphMaxHeight(667));
		const proMax = sheetGraphFit(view, 406, sheetGraphMaxHeight(956));
		expect(proMax.base / se.base).toBeCloseTo(573 / 400);
	});

	it("gives no frame before the layout gives a width", () => {
		const fit = sheetGraphFit({ w: 300, h: 200 }, 0, SHEET_GRAPH_MAX_H);
		expect(fit.frame).toEqual({ w: 0, h: 0 });
		expect(sheetGraphFit({ w: Number.NaN, h: 1 }, 300, 400).base).toBe(1);
	});

	it("lets the pinch zoom past MAX_ZOOM when the fit is small, and drags keep that zoom", () => {
		const view = { x: 0, y: 0, w: 2000, h: 100 };
		const fit = sheetGraphFit(view, 300, SHEET_GRAPH_MAX_H);
		const start = fitViewport(view, fit.frame, fit.base);
		const vp = pinchViewport(
			view,
			fit.frame,
			fit.base,
			start,
			100,
			{ x: 0, y: 0 },
			undefined,
			fit.maxZoom,
		);
		expect(vp.zoom).toBeCloseTo(fit.maxZoom);
		expect(fit.maxZoom).toBeGreaterThan(MAX_ZOOM);
		expect(panViewport(view, fit.frame, fit.base, vp, -20, 0, fit.maxZoom).zoom).toBeCloseTo(
			fit.maxZoom,
		);
	});

	it.each(PLANS)("PlanSheetGraph shows the whole %s plan at the start", async (_, t) => {
		await render(
			<GestureHandlerRootView>
				<PlanSheetGraph tree={t} statuses={new Map()} />
			</GestureHandlerRootView>,
		);
		await frameWidth(295);
		const data = graph(t, GLOW_REACH);
		const p = screen.getByTestId("plan-graph-svg").props as Record<string, number>;
		expect(p.minX).toBeLessThanOrEqual(data.view.x + 0.01);
		expect(p.minY).toBeLessThanOrEqual(data.view.y + 0.01);
		expect(p.minX + p.vbWidth).toBeGreaterThanOrEqual(data.view.x + data.view.w - 0.01);
		expect(p.minY + p.vbHeight).toBeGreaterThanOrEqual(data.view.y + data.view.h - 0.01);
		expect(screen.getByText("Pinch or double-tap to zoom. Drag to move.")).toBeTruthy();
	});

	describe("the gestures", () => {
		const sheet = (t: PlanTree) => (
			<GestureHandlerRootView>
				<PlanSheetGraph tree={t} statuses={new Map()} />
			</GestureHandlerRootView>
		);
		const shown = () => {
			const p = screen.getByTestId("plan-graph-svg").props as Record<string, number>;
			return { x: p.minX, y: p.minY, w: p.vbWidth, h: p.vbHeight };
		};
		// The latest config of a gesture hook, with only the parts that the tests use.
		type Handlers = Record<
			"onBegin" | "onUpdate" | "onFinalize" | "onActivate",
			(e: object) => void
		>;
		const latest = (hook: unknown) =>
			(hook as jest.Mock).mock.calls.at(-1)![0] as Handlers & Record<string, unknown>;
		const doubleTap = () => act(async () => latest(useTapGesture).onActivate({ x: 100, y: 100 }));
		const pinch = (scale: number) =>
			act(async () => {
				const g = latest(usePinchGesture);
				g.onBegin({});
				g.onUpdate({ scale, focalX: 100, focalY: 100 });
				g.onFinalize({});
			});

		it("a double-tap zooms in, and the next one shows the whole graph again", async () => {
			await render(sheet(TIDES));
			await frameWidth(295);
			const fit = shown();
			expect(latest(useTapGesture).numberOfTaps).toBe(2);
			await doubleTap();
			expect(shown().w).toBeCloseTo(fit.w / 2.5);
			await doubleTap();
			expect(shown()).toEqual(fit);
		});

		it("a double-tap on a very large plan zooms in to readable text", async () => {
			await render(sheet(fan(13)));
			await frameWidth(295);
			await doubleTap();
			expect(295 / shown().w).toBeCloseTo(1);
		});

		it("uses the screen height for the frame", async () => {
			const spy = jest
				.spyOn(ReactNative.Dimensions, "get")
				.mockReturnValue({ width: 440, height: 956, scale: 3, fontScale: 1 });
			try {
				await render(sheet(chain(15)));
				await frameWidth(406);
				expect(screen.getByTestId("plan-graph-frame")).toHaveStyle({ height: 573 });
			} finally {
				spy.mockRestore();
			}
		});

		it("a pinch zooms to the reading size at most and to the fit at least", async () => {
			await render(sheet(fan(13)));
			await frameWidth(295);
			const fit = shown();
			expect(latest(usePanGesture).enabled).toBe(false);
			await pinch(1000);
			expect(295 / shown().w).toBeCloseTo(MAX_SCALE);
			expect(fit.w / shown().w).toBeGreaterThan(MAX_ZOOM);
			// Zoomed in, one finger moves the graph and keeps the zoom.
			const before = shown();
			expect(latest(usePanGesture).enabled).toBe(true);
			await act(async () => {
				const g = latest(usePanGesture);
				g.onBegin({});
				g.onUpdate({ translationX: -20, translationY: 0 });
				g.onFinalize({});
			});
			expect(shown().w).toBeCloseTo(before.w);
			expect(shown().x).toBeCloseTo(before.x + 20 / MAX_SCALE);
			await pinch(0.0001);
			expect(shown().w).toBeCloseTo(fit.w);
		});

		it("shows the whole new plan when the plan changes after a zoom out", async () => {
			const view = await render(sheet(chain(3)));
			await frameWidth(295);
			await doubleTap();
			await doubleTap();
			await view.rerender(sheet(fan(5)));
			const data = graph(fan(5), GLOW_REACH);
			const w = shown();
			expect(w.x).toBeLessThanOrEqual(data.view.x + 0.01);
			expect(w.y).toBeLessThanOrEqual(data.view.y + 0.01);
			expect(w.x + w.w).toBeGreaterThanOrEqual(data.view.x + data.view.w - 0.01);
			expect(w.y + w.h).toBeGreaterThanOrEqual(data.view.y + data.view.h - 0.01);
		});
	});
});
