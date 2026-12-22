import {
	doubleTapViewport,
	panViewport,
	pinchViewport,
	type GraphViewport,
	type PlanGraphData,
	type SheetGraphFit,
} from "@/lib/plan-graph";

interface GestureState extends SheetGraphFit {
	view: PlanGraphData["view"];
	current: GraphViewport | null;
}

type Point = { x: number; y: number };

/**
 * The pinch, drag and double-tap of the Plan sheet graph, for react-native-gesture-handler
 * (native recognizers: a JS PanResponder loses its touches to the sheet's
 * scroll view). The callbacks run on the JS thread and read the latest render
 * through `sync` (called in a layout effect). `onActive` tells the sheet to
 * stop its own scroll while a pinch or drag runs.
 */
export function createGraphGesture(
	setVp: (vp: GraphViewport) => void,
	onActive: (active: boolean) => void,
) {
	let live: GestureState | null = null;
	let pinchStart: { vp: GraphViewport; focus: Point | null } | null = null;
	let panStart: GraphViewport | null = null;
	return {
		sync: (state: GestureState | null) => {
			live = state;
		},
		pinchBegin: () => {
			if (!live?.current) return;
			pinchStart = { vp: live.current, focus: null };
			onActive(true);
		},
		pinchUpdate: (e: { scale: number; focalX: number; focalY: number }) => {
			if (!live || !pinchStart) return;
			const to = { x: e.focalX, y: e.focalY };
			// The first update gives the point where the fingers started.
			pinchStart.focus ??= to;
			setVp(
				pinchViewport(
					live.view,
					live.frame,
					live.base,
					pinchStart.vp,
					e.scale,
					pinchStart.focus,
					to,
					live.maxZoom,
				),
			);
		},
		pinchEnd: () => {
			pinchStart = null;
			onActive(false);
		},
		panBegin: () => {
			if (!live?.current) return;
			panStart = live.current;
			onActive(true);
		},
		panUpdate: (e: { translationX: number; translationY: number }) => {
			// A pinch moves the graph itself.
			if (!live || !panStart || pinchStart) return;
			setVp(
				panViewport(
					live.view,
					live.frame,
					live.base,
					panStart,
					e.translationX,
					e.translationY,
					live.maxZoom,
				),
			);
		},
		panEnd: () => {
			panStart = null;
			onActive(false);
		},
		/** Zoom in around the tap, or back to the fit when zoomed in. */
		doubleTap: (e: { x: number; y: number }) => {
			if (!live?.current) return;
			setVp(doubleTapViewport(live.view, live.frame, live.base, live.current, e, live.tapZoom));
		},
	};
}
