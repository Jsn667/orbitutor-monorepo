/**
 * The setup flow in two places (slice L7): the dialog (the setup gate on Home
 * and New session) and the inline panel (the onboarding wizard's model slots
 * page). Only the inline panel prefills the recommended models, and it has no
 * header and no close control. A prefill writes nothing. Fetch is wholly
 * stubbed: the tests assert that no request writes.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import { RECOMMENDED_MODELS, type ModelCatalogEntry } from "@orbitutor/core";
import { SetupDialog, SetupPanel } from "../src/components/setup-dialog.tsx";
import { prefillFromSlots, prefillLevels } from "../src/components/setup-prefill.ts";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";
import { installModalDom } from "./helpers/modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
});
installModalDom(dom);
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
const { createRoot } = await import("react-dom/client");

const rec = RECOMMENDED_MODELS.openai!;
const row = (id: string, provider = "openai"): ModelCatalogEntry => ({
	id, name: id, provider, reasoning: false, input: ["text", "image"], supportedLevels: ["off"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024,
});
const openaiRows = [...new Set(Object.values(rec))].map((id) => row(id));
const noPins = { strong: null, cheap: null, vision: null };

describe("prefillFromSlots and prefillLevels with the recommendation (tester)", () => {
	it("without recommend, a slot with no pin stays empty", () => {
		assert.deepEqual(prefillFromSlots(openaiRows, noPins), {});
		assert.deepEqual(prefillLevels({ models: openaiRows, providers: [], slots: noPins }), {});
	});

	it("with recommend, a slot with no pin opens with the recommended model and its level", () => {
		const pre = prefillFromSlots(openaiRows, noPins, true);
		assert.deepEqual(
			{ strong: pre.strong?.id, cheap: pre.cheap?.id, vision: pre.vision?.id },
			{ strong: rec.strong, cheap: rec.cheap, vision: rec.vision },
		);
		// Each fixture model supports only "off", so a fresh pick gets "off".
		assert.deepEqual(prefillLevels({ models: openaiRows, providers: [], slots: noPins }, true), { strong: "off", cheap: "off", vision: "off" });
	});

	it("with recommend, a saved pin still wins, with its saved level", () => {
		const other = row("fixture-pinned", "openai");
		const slots = { strong: { model: { provider: "openai", id: other.id }, thinkingLevel: "high" as const }, cheap: null, vision: null };
		const pre = prefillFromSlots([...openaiRows, other], slots, true);
		assert.equal(pre.strong?.id, other.id);
		assert.equal(pre.cheap?.id, rec.cheap);
		assert.equal(prefillLevels({ models: [...openaiRows, other], providers: [], slots }, true).strong, "high");
	});

	it("a pin without a saved level gets the level of its own model (provider and id)", () => {
		const levelled = (provider: string, id: string, level: "low" | "medium" | "high"): ModelCatalogEntry => ({ ...row(id, provider), supportedLevels: [level] });
		// Each model supports one level, so a fresh pick of it gets that level.
		const models = [levelled("x", "m", "high"), levelled("y", "n", "medium"), levelled("y", "m", "low")];
		const slots = { strong: { model: { provider: "y", id: "m" } }, cheap: null, vision: null };
		assert.deepEqual(prefillLevels({ models, providers: [], slots }), { strong: "low" });
		assert.deepEqual(prefillLevels({ models, providers: [], slots }, true), { strong: "low" });
	});

	it("a pin keeps its saved level when its model is not in the catalog", () => {
		const slots = { strong: { model: { provider: "gone", id: "vanished" }, thinkingLevel: "medium" as const }, cheap: null, vision: null };
		assert.deepEqual(prefillLevels({ models: openaiRows, providers: [], slots }), { strong: "medium" });
	});

	it("a catalog without slots (an older shape) prefills no level and does not fail", () => {
		assert.deepEqual(prefillLevels({ models: openaiRows, providers: [] }), {});
	});

	it("with recommend and no full recommendation, nothing prefills", () => {
		assert.deepEqual(prefillFromSlots([row("some-model", "groq")], noPins, true), {});
		assert.deepEqual(prefillLevels(undefined, true), {});
	});
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let done = 0;

async function mount(node: React.ReactNode) {
	done = 0;
	globalThis.fetch = async (input, init) => {
		assert.equal(init?.method ?? "GET", "GET", "opening setup must not write");
		const path = new URL(String(input), "http://localhost").pathname;
		if (path === "/api/keys") return Response.json({ providers: [{ id: "openai", envVar: "OPENAI_API_KEY", label: "OpenAI" }], keys: [] });
		if (path === "/api/models") return Response.json({ providers: [{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: true }], models: openaiRows, slots: noPins });
		return Response.json({});
	};
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => { root!.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>); });
	for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const query = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
const originalFetch = globalThis.fetch;

afterEach(async () => {
	await act(async () => { root?.unmount(); });
	root = null;
	host?.remove();
	host = null;
	globalThis.fetch = originalFetch;
	assert.equal(done, 0, "a prefill saves nothing");
});

describe("SetupPanel and SetupDialog (tester)", () => {
	it("the inline panel has no frame, no header and no close control, and prefills the recommendation", async () => {
		await mount(<SetupPanel onClose={() => {}} onDone={() => { done++; }} />);
		assert.equal(query("setup-inline") !== null, true);
		assert.equal(query("setup-dialog") === null, true);
		assert.equal(query("setup-close") === null, true, "no close control in a page");
		assert.equal(document.body.textContent?.includes("Set up your models"), false, "no dialog header in a page");
		assert.equal(query("setup-needed-strong") === null, true, "the recommended model fills the slot");
		assert.equal(query("setup-save")?.hasAttribute("disabled"), false);
	});

	it("the dialog keeps its header and close control, and never prefills the recommendation", async () => {
		await mount(<SetupDialog open onClose={() => {}} onDone={() => { done++; }} />);
		assert.equal(query("setup-dialog") !== null, true);
		assert.equal(query("setup-inline") === null, true);
		assert.equal(query("setup-close") !== null, true);
		assert.equal(document.body.textContent?.includes("Set up your models"), true);
		for (const slot of ["strong", "cheap", "vision"]) assert.equal(query(`setup-needed-${slot}`) !== null, true, `${slot} is marked needed`);
		assert.equal(query("setup-save")?.hasAttribute("disabled"), true);
	});
});
