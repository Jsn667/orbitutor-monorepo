/**
 * Slice L1: the strength ring on each complete step of the plan view
 * (src/components/plan-strength.tsx, docs/practice/PLAN.md 4.5). The fetch
 * of GET /api/practice/steps, the ring drawing, and the error line.
 */
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PracticeStepView } from "@orbitutor/core/practice-steps";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";
import { blockLayout, chartMeasure } from "../src/components/plan-layout.ts";
import { PlanDiagram, PlanPopup } from "../src/components/plan-block.tsx";
import { loadPlanStrength, ringArc, StrengthNotice, StrengthRings, type PlanStrength } from "../src/components/plan-strength.tsx";

import { TestRouter } from "./helpers/test-router.tsx";
const render = (node: ReactNode) => renderMarkup(<TestRouter><InteractionLayersProvider>{node}</InteractionLayersProvider></TestRouter>);
const NOW = new Date(2026, 11, 1, 10).getTime();
const TOMORROW = new Date(2026, 11, 2, 10).toISOString();
const view = (stepId: string, level: PracticeStepView["level"] = "new"): PracticeStepView => ({ stepId, level, completedAt: null, dueAt: TOMORROW, sessions: 0 });
const json = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("loadPlanStrength", () => {
	it("reads the steps of the lesson", async () => {
		const calls: string[] = [];
		const result = await loadPlanStrength(async (url) => {
			calls.push(String(url));
			return json({ lessonChatId: "chat_1", steps: [view("a")] })();
		}, "chat_1");
		assert.deepEqual(calls, ["/api/practice/steps?lesson=chat_1"]);
		assert.deepEqual(result, { views: new Map([["a", view("a")]]), error: null });
	});

	it("gives a clear error for a refusal, a bad body or no connection (error state: fetch failure)", async () => {
		const failures = [json({ error: "The practice data could not be read." }, 500), json({ nope: true }), async () => { throw new TypeError("fetch failed"); }];
		for (const fetchImpl of failures) {
			const result = await loadPlanStrength(fetchImpl as typeof fetch, "chat_1");
			assert.equal(result.views.size, 0);
			assert.equal(result.error, "Step strength could not load.");
		}
	});
});

describe("StrengthRings", () => {
	const nodes = [{ id: "a", title: "Alpha" }, { id: "b", title: "Beta" }, { id: "c", title: "Gamma" }];
	const layout = blockLayout(nodes, [{ from: "a", to: "b" }], chartMeasure);
	const strength: PlanStrength = { views: new Map([["a", view("a")], ["b", view("b", "strong")]]), error: null };

	it("draws one ring for each complete step only, with its text", () => {
		const html = render(<StrengthRings strength={strength} layout={layout} nodes={nodes} pad={4} now={NOW} />);
		assert.match(html, /data-testid="plan-ring-a"[^>]*data-level="new"/);
		assert.match(html, /data-testid="plan-ring-b"[^>]*data-level="strong"/);
		assert.doesNotMatch(html, /plan-ring-c/);
		assert.match(html, /<title>Alpha: New · Due tomorrow<\/title>/);
		assert.match(html, /<title>Beta: Strong · Due tomorrow<\/title>/);
	});

	it("keeps the ring texts readable by a screen reader", () => {
		const html = render(<StrengthRings strength={strength} layout={layout} nodes={nodes} pad={4} now={NOW} />);
		assert.match(html, /<svg[^>]*aria-label="Step strength"/);
		assert.doesNotMatch(html, /aria-hidden="true"/);
	});

	it("puts each ring at the top-right corner of its step", () => {
		const html = render(<StrengthRings strength={strength} layout={layout} nodes={nodes} pad={4} now={NOW} />);
		for (const id of ["a", "b"]) {
			const x = layout.x.get(id)! + layout.nodeW.get(id)!;
			const y = layout.y.get(id)!;
			assert.match(html, new RegExp(`<g transform="translate\\(${x}, ${y}\\)"[^>]*data-testid="plan-ring-${id}"`));
		}
	});

	it("draws no ring for a step that is not in the plan (error state: the plan changed)", () => {
		const gone: PlanStrength = { views: new Map([["gone", view("gone")]]), error: null };
		const html = render(<StrengthRings strength={gone} layout={layout} nodes={nodes} pad={4} now={NOW} />);
		assert.doesNotMatch(html, /plan-ring-/);
	});

	it("uses the same box and viewBox as the plan diagram, so the rings line up with the steps", () => {
		const moved = { ...layout, originX: -12, originY: -6 };
		const svgTag = (html: string) => /<svg[^>]*>/.exec(html)![0];
		const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1];
		const diagram = svgTag(render(<PlanDiagram layout={moved} nodes={nodes} edges={[{ from: "a", to: "b" }]} statusOf={() => "upcoming"} markerId="m" pad={4} naturalSize />));
		const rings = svgTag(render(<StrengthRings strength={strength} layout={moved} nodes={nodes} pad={4} now={NOW} />));
		const viewBox = attr(diagram, "viewBox")!;
		assert.equal(attr(rings, "viewBox"), viewBox);
		// The diagram draws 1 svg unit as 1 px (naturalSize): its width is the viewBox width.
		const [, , boxW, boxH] = viewBox.split(" ");
		assert.match(diagram, new RegExp(`width:${boxW}px`));
		assert.equal(attr(rings, "width"), boxW);
		assert.equal(attr(rings, "height"), boxH);
	});

	it("draws New as an empty dashed ring, and fills the other levels by their arc", () => {
		const all: PlanStrength = { views: new Map(nodes.map((n, i) => [n.id, view(n.id, (["new", "weak", "okay"] as const)[i])])), error: null };
		const html = render(<StrengthRings strength={all} layout={layout} nodes={nodes} pad={4} now={NOW} />);
		const ring = (id: string) => new RegExp(`data-testid="plan-ring-${id}".*?</g>`).exec(html)![0];
		const circles = (id: string) => [...ring(id).matchAll(/<circle ([^>]*)>/g)].map((m) => m[1]!);
		const attr = (circle: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(circle)?.[1];
		// The New ring: the background disc and one dashed track, no filled arc.
		const fresh = circles("a");
		assert.equal(fresh.length, 2);
		assert.ok(attr(fresh[1]!, "stroke-dasharray"));
		for (const [id, level] of [["b", "weak"], ["c", "okay"]] as const) {
			const [, track, arc] = circles(id);
			assert.equal(attr(track!, "stroke-dasharray"), undefined, `${level}: the track is solid`);
			const r = Number(attr(arc!, "r"));
			const [filled, total] = attr(arc!, "stroke-dasharray")!.split(" ").map(Number);
			assert.ok(Math.abs(total! - 2 * Math.PI * r) < 1e-6, `${level}: the dash period is the circumference`);
			assert.ok(Math.abs(filled! - ringArc(level) * 2 * Math.PI * r) < 1e-6, `${level}: the arc is ${ringArc(level)} of the ring`);
		}
	});

	it("draws nothing with no complete step", () => {
		assert.equal(render(<StrengthRings strength={{ views: new Map(), error: null }} layout={layout} nodes={nodes} pad={4} now={NOW} />), "");
	});

	it("fills the ring by level", () => {
		assert.equal(ringArc("new"), 0);
		assert.ok(ringArc("weak") > 0 && ringArc("weak") < ringArc("okay"));
		assert.ok(ringArc("okay") < ringArc("strong"));
		assert.equal(ringArc("strong"), 1);
	});
});

describe("StrengthNotice", () => {
	it("shows the error line, and nothing without an error", () => {
		assert.match(render(<StrengthNotice strength={{ views: new Map(), error: "Step strength could not load." }} />), /Step strength could not load\./);
		assert.equal(render(<StrengthNotice strength={{ views: new Map(), error: null }} />), "");
	});
});

describe("PlanPopup with a lesson id", () => {
	it("renders with the ring layer before the fetch (no rings yet)", () => {
		const html = render(<PlanPopup messages={[]} chatId="chat_1" onClose={() => {}} />);
		assert.match(html, /plan-popup/);
		assert.doesNotMatch(html, /plan-ring-/);
	});
});
