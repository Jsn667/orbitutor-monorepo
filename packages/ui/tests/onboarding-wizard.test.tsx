import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { OnboardingHost } from "../src/components/onboarding/onboarding-wizard.tsx";
import { ONBOARDING_COPY } from "../src/components/onboarding/onboarding-pages.tsx";
import { openOnboarding } from "../src/components/onboarding/onboarding-signal.ts";
import { RunSetupAgain } from "../src/components/onboarding/run-setup-again.tsx";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";
import { AppFactsProvider, type AppSlots } from "../src/providers.tsx";
import { CapabilitiesProvider, ALL_CAPABILITIES_ON } from "../src/components/capabilities.tsx";
import { installModalDom } from "./helpers/modal-dom.ts";
import type { ModelCatalogEntry } from "@orbitutor/core/contracts/models";
import { RECOMMENDED_MODELS, type OnboardingSettings } from "@orbitutor/core";

// Slice L7: the onboarding wizard, mounted against an isolated DOM with a
// stubbed fetch. Writes go only to the stub; no real key or setting moves.
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
});
installModalDom(dom);
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const originalFetch = globalThis.fetch;
const provider = { id: "openrouter", envVar: "OPENROUTER_API_KEY", label: "OpenRouter" };
const model: ModelCatalogEntry = {
	id: "fixture-text",
	name: "Fixture text",
	provider: provider.id,
	reasoning: false,
	input: ["text", "image"],
	supportedLevels: ["off"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8192,
	maxTokens: 1024,
};
const pinned = { model: { provider: provider.id, id: model.id } };

interface Fixture {
	onboarding?: OnboardingSettings;
	keyed?: boolean;
	configured?: boolean;
	settingsFails?: boolean;
	writeFails?: boolean;
	slots?: AppSlots;
	/** Catalog rows instead of the one fixture model. */
	models?: ModelCatalogEntry[];
}
let root: Root | null = null;
let host: HTMLDivElement | null = null;
let writes: { path: string; body: unknown }[] = [];
let navigated: string[] = [];

async function mount(fixture: Fixture = {}) {
	writes = [];
	navigated = [];
	let onboarding = fixture.onboarding;
	globalThis.fetch = async (input, init) => {
		const path = new URL(String(input), "http://localhost").pathname;
		const method = init?.method ?? "GET";
		if (method === "PUT" && path === "/api/settings/models") {
			writes.push({ path, body: JSON.parse(String(init?.body)) });
			return Response.json({ settings: { version: 1 } });
		}
		if (method === "PUT") {
			assert.equal(path, "/api/settings/onboarding", `unexpected write to ${path}`);
			const body = JSON.parse(String(init?.body)) as OnboardingSettings;
			writes.push({ path, body });
			if (fixture.writeFails) throw new Error("fixture network failure");
			onboarding = body;
			return Response.json({ settings: { version: 1, onboarding } });
		}
		if (path === "/api/settings") {
			if (fixture.settingsFails) return new Response("boom", { status: 500 });
			return Response.json({ settings: { version: 1, ...(onboarding ? { onboarding } : {}) } });
		}
		if (path === "/api/keys") return Response.json({ providers: [provider], keys: [] });
		if (path === "/api/models") {
			const slot = fixture.configured ? pinned : null;
			return Response.json({
				providers: [{ ...provider, keyPresent: !!fixture.keyed }],
				models: fixture.models ?? (fixture.keyed ? [model] : []),
				slots: { strong: slot, cheap: slot, vision: slot },
			});
		}
		if (path === "/api/custom-provider") return Response.json({});
		return new Response("not found", { status: 404 });
	};
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(
			<CapabilitiesProvider capabilities={{ ...ALL_CAPABILITIES_ON, chatgptSubscription: "off", copilotSubscription: "off", xaiSubscription: "off" }}>
				<AppFactsProvider facts={{}} slots={fixture.slots ?? {}}>
					<InteractionLayersProvider>
						<OnboardingHost navigate={(path) => navigated.push(path)} />
						<RunSetupAgain onClose={() => {}} />
					</InteractionLayersProvider>
				</AppFactsProvider>
			</CapabilitiesProvider>,
		);
	});
	await settle();
}

async function settle() {
	for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const query = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
function element(testid: string): HTMLElement {
	const node = query(testid);
	assert.ok(node, `expected ${testid}`);
	return node;
}
async function click(testid: string) {
	const target = element(testid);
	await act(async () => {
		for (const type of ["pointerdown", "pointerup", "click"]) {
			const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
			Object.assign(event, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, detail: 1 });
			target.dispatchEvent(event);
		}
	});
	await settle();
}
const disabled = (testid: string) => element(testid).hasAttribute("disabled");
const pageShown = (page: string) => query(`onboarding-page-${page}`) !== null;

afterEach(async () => {
	await act(async () => { root?.unmount(); });
	root = null;
	host?.remove();
	host = null;
	globalThis.fetch = originalFetch;
});

describe("onboarding wizard: when it shows", () => {
	it("shows at the first start (nothing saved, no model slots) on the welcome page", async () => {
		await mount();
		assert.ok(query("onboarding-wizard"));
		assert.ok(pageShown("welcome"));
		assert.equal(element("onboarding-step").textContent, "Step 1 of 5");
		assert.ok(disabled("onboarding-back"), "Back is off on the first page");
	});

	it("does not show for a learner whose model slots were set up before the wizard existed", async () => {
		await mount({ keyed: true, configured: true });
		assert.equal(query("onboarding-wizard") === null, true);
	});

	it("does not show when the settings record cannot load", async () => {
		await mount({ settingsFails: true });
		assert.equal(query("onboarding-wizard") === null, true);
	});

	it("resumes at the first page with no status after a restart", async () => {
		await mount({ onboarding: { pages: { welcome: "done", access: "skipped" } } });
		assert.ok(pageShown("models"));
		assert.equal(element("onboarding-step").textContent, "Step 3 of 5");
	});

	it("does not show again when each page is done or skipped", async () => {
		await mount({ onboarding: { pages: { welcome: "done", access: "done", models: "skipped", dictation: "skipped", lesson: "done" } } });
		assert.equal(query("onboarding-wizard") === null, true);
	});

	it("Run setup again opens the wizard at the first page", async () => {
		await mount({ keyed: true, configured: true, onboarding: { pages: { welcome: "done", access: "done", models: "done", dictation: "done", lesson: "done" } } });
		assert.equal(query("onboarding-wizard") === null, true);
		await click("settings-run-setup");
		assert.ok(pageShown("welcome"));
		await act(async () => { openOnboarding(); });
		assert.ok(pageShown("welcome"));
	});
});

describe("onboarding wizard: Next, Skip and Back", () => {
	it("Next stores done for the page and opens the next page", async () => {
		await mount();
		await click("onboarding-next");
		assert.deepEqual(writes.map((w) => w.body), [{ pages: { welcome: "done" } }]);
		assert.ok(pageShown("access"));
		assert.equal(element("onboarding-step").textContent, "Step 2 of 5");
	});

	it("Skip stores skipped; Back goes back and stores nothing", async () => {
		await mount();
		await click("onboarding-next");
		await click("onboarding-skip");
		assert.deepEqual(writes.at(-1)?.body, { pages: { welcome: "done", access: "skipped" } });
		assert.ok(pageShown("models"));
		const count = writes.length;
		await click("onboarding-back");
		assert.ok(pageShown("access"));
		assert.equal(writes.length, count);
	});

	it("a failed write shows a clear message and stays on the page", async () => {
		await mount({ writeFails: true });
		await click("onboarding-next");
		assert.ok(pageShown("welcome"));
		assert.equal(element("onboarding-error").textContent, ONBOARDING_COPY.saveFailed);
		assert.equal(element("onboarding-error").getAttribute("role"), "alert");
	});
});

describe("onboarding wizard: pages", () => {
	it("model access shows the Providers section's model keys, and Next waits for access", async () => {
		await mount({ onboarding: { pages: { welcome: "done" } } });
		assert.ok(pageShown("access"));
		assert.ok(query("group-provider-keys"));
		assert.equal(query("group-dictation") === null, true);
		assert.equal(query("group-search") === null, true);
		assert.ok(disabled("onboarding-next"));
		assert.equal(element("onboarding-needed").textContent, ONBOARDING_COPY.access.needed);
		assert.equal(disabled("onboarding-skip"), false);
	});

	it("model access: Next is on once a provider key is present", async () => {
		await mount({ keyed: true, onboarding: { pages: { welcome: "done" } } });
		assert.equal(disabled("onboarding-next"), false);
		assert.equal(query("onboarding-needed") === null, true);
	});

	it("model slots reuse the setup flow inline, and Next waits for the slots", async () => {
		await mount({ keyed: true, onboarding: { pages: { welcome: "done", access: "done" } } });
		assert.ok(pageShown("models"));
		assert.ok(query("setup-inline"));
		assert.equal(query("setup-dialog") === null, true, "no dialog in a dialog");
		assert.ok(query("setup-stage-pickers"));
		assert.ok(disabled("onboarding-next"));
	});

	it("model slots prefill a connected provider's recommended models; Save stores them and moves on", async () => {
		const rec = RECOMMENDED_MODELS.openai!;
		const row = (id: string): ModelCatalogEntry => ({ ...model, id, name: id, provider: "openai" });
		await mount({ keyed: true, models: [...new Set(Object.values(rec))].map(row), onboarding: { pages: { welcome: "done", access: "done" } } });
		assert.equal(query("setup-needed-strong") === null, true, "a recommended slot is not marked needed");
		assert.equal(disabled("setup-save"), false);
		await click("setup-save");
		const saved = writes.find((w) => w.path === "/api/settings/models")?.body as Record<string, { model: { provider: string; id: string } }>;
		assert.deepEqual(saved.strong?.model, { provider: "openai", id: rec.strong });
		assert.deepEqual(saved.cheap?.model, { provider: "openai", id: rec.cheap });
		assert.deepEqual(saved.vision?.model, { provider: "openai", id: rec.vision });
		assert.deepEqual(writes.at(-1)?.body, { pages: { welcome: "done", access: "done", models: "done" } });
		assert.ok(pageShown("dictation"));
	});

	it("dictation shows only the Providers section's dictation group", async () => {
		await mount({ onboarding: { pages: { welcome: "done", access: "skipped", models: "skipped" } } });
		assert.ok(pageShown("dictation"));
		assert.ok(query("group-dictation"));
		assert.equal(query("group-provider-keys") === null, true);
		assert.equal(disabled("onboarding-next"), false, "an optional page never blocks Next");
	});

	it("the web app (no phone slot) has no phone page", async () => {
		await mount({ onboarding: { pages: { welcome: "done", access: "skipped", models: "skipped" } } });
		await click("onboarding-next");
		assert.ok(pageShown("lesson"));
	});

	it("the desktop (phone slot) has a phone page with the app's pairing control", async () => {
		const PhonePairing = () => <button type="button" data-testid="fixture-phone">Phone Access…</button>;
		await mount({ slots: { PhonePairing }, onboarding: { pages: { welcome: "done", access: "skipped", models: "skipped", dictation: "done" } } });
		assert.equal(element("onboarding-step").textContent, "Step 5 of 6");
		assert.ok(pageShown("phone"));
		assert.ok(query("fixture-phone"));
	});

	it("start the first lesson: stores done, closes the wizard and opens a new lesson", async () => {
		await mount({ keyed: true, configured: true, onboarding: { pages: { welcome: "done", access: "done", models: "done", dictation: "skipped" } } });
		assert.ok(pageShown("lesson"));
		assert.equal(query("onboarding-no-access") === null, true);
		assert.equal(element("onboarding-next").textContent, ONBOARDING_COPY.lesson.start);
		await click("onboarding-next");
		assert.deepEqual(writes.at(-1)?.body, { pages: { welcome: "done", access: "done", models: "done", dictation: "skipped", lesson: "done" } });
		assert.equal(query("onboarding-wizard") === null, true);
		assert.deepEqual(navigated, ["/chat/new"]);
	});

	it("the lesson page says that model access is missing, and Finish opens no lesson", async () => {
		await mount({ onboarding: { pages: { welcome: "done", access: "skipped", models: "skipped", dictation: "skipped" } } });
		assert.equal(element("onboarding-no-access").textContent, ONBOARDING_COPY.lesson.noAccess);
		assert.equal(element("onboarding-next").textContent, ONBOARDING_COPY.lesson.finish);
		await click("onboarding-next");
		assert.equal(query("onboarding-wizard") === null, true);
		assert.deepEqual(navigated, []);
	});

	it("Skip on the last page closes the wizard and stores skipped", async () => {
		await mount({ onboarding: { pages: { welcome: "done", access: "skipped", models: "skipped", dictation: "skipped" } } });
		await click("onboarding-skip");
		assert.deepEqual(writes.at(-1)?.body, { pages: { welcome: "done", access: "skipped", models: "skipped", dictation: "skipped", lesson: "skipped" } });
		assert.equal(query("onboarding-wizard") === null, true);
		assert.deepEqual(navigated, []);
	});
});
