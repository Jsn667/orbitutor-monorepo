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
import { PlanPopup } from "../src/components/plan-block.tsx";
import { loadPlanStrength, ringArc, StrengthNotice, StrengthRings, type PlanStrength } from "../src/components/plan-strength.tsx";

const render = (node: ReactNode) => renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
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
