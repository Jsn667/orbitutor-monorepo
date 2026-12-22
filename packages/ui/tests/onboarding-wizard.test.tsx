import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { OnboardingHost } from "../src/components/onboarding/onboarding-wizard.tsx";
import { ONBOARDING_COPY } from "../src/components/onboarding/onboarding-pages.tsx";
import { openOnboarding } from "../src/components/onboarding/onboarding-signal.ts";
import { notifySettingsSaved } from "../src/components/settings-signal.ts";
import { RunSetupAgain } from "../src/components/onboarding/run-setup-again.tsx";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";
import { AppFactsProvider, type AppSlots } from "../src/providers.tsx";
import { CapabilitiesProvider, ALL_CAPABILITIES_ON } from "../src/components/capabilities.tsx";
import { installModalDom } from "./helpers/modal-dom.ts";
import type { ModelCatalogEntry } from "@orbitutor/core/contracts/models";
import { SETUP_SAVE_FAILED } from "../src/components/setup-dialog.tsx";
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
// React's change events check `oninput` when react-dom/client loads: define
// it, then load react-dom/client, so that a typed key reaches onChange.
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
const { createRoot } = await import("react-dom/client");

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
	/** The onboarding write waits until the test calls `release`. */
	writeHangs?: boolean;
	/** GET /api/models fails until the test sets `catalogDown` to false. */
	catalogFails?: boolean;
	/** PUT /api/settings/models answers 500. */
	modelsWriteFails?: boolean;
	/** PUT /api/keys/<name> answers 400 with this error, else 200 and the key counts. */
	keyRejected?: string;
}
let root: Root | null = null;
let host: HTMLDivElement | null = null;
let writes: { path: string; body: unknown }[] = [];
let navigated: string[] = [];
let release: () => void = () => {};
let catalogDown = false;

async function mount(fixture: Fixture = {}) {
	writes = [];
	navigated = [];
	let onboarding = fixture.onboarding;
	let keyed = !!fixture.keyed;
	catalogDown = !!fixture.catalogFails;
	globalThis.fetch = async (input, init) => {
		const path = new URL(String(input), "http://localhost").pathname;
		const method = init?.method ?? "GET";
		if (method === "PUT" && path === "/api/settings/models") {
			writes.push({ path, body: JSON.parse(String(init?.body)) });
			if (fixture.modelsWriteFails) return Response.json({ error: "fixture disk full" }, { status: 500 });
			return Response.json({ settings: { version: 1 } });
		}
		if (method === "PUT" && path === `/api/keys/${provider.envVar}`) {
			// The key value stays in the stub: the test records only the path.
			writes.push({ path, body: null });
			if (fixture.keyRejected) return Response.json({ error: fixture.keyRejected }, { status: 400 });
			keyed = true;
			return Response.json({ status: {} });
		}
		if (method === "PUT") {
			assert.equal(path, "/api/settings/onboarding", `unexpected write to ${path}`);
			const body = JSON.parse(String(init?.body)) as OnboardingSettings;
			writes.push({ path, body });
			if (fixture.writeHangs) await new Promise<void>((resolve) => { release = resolve; });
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
			if (catalogDown) return new Response("boom", { status: 500 });
			const slot = fixture.configured ? pinned : null;
			return Response.json({
				providers: [{ ...provider, keyPresent: keyed }],
				models: fixture.models ?? (keyed ? [model] : []),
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
async function typeInto(testid: string, value: string) {
	const input = element(testid) as HTMLInputElement;
	// The prototype setter: React's value tracker then sees a change.
	let proto: object | null = Object.getPrototypeOf(input);
	while (proto && !Object.getOwnPropertyDescriptor(proto, "value")) proto = Object.getPrototypeOf(proto);
	const setter = proto && Object.getOwnPropertyDescriptor(proto, "value")?.set;
	assert.ok(setter, "an input value setter");
	await act(async () => {
		input.focus();
		setter.call(input, value);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}
async function escape() {
	await act(async () => {
		const key = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(key, { key: "Escape" });
		document.dispatchEvent(key);
	});
	await settle();
}
const onboardingWrites = () => writes.filter((w) => w.path === "/api/settings/onboarding");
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

describe("onboarding wizard: edges (tester)", () => {
	it("Back clears the error line of a failed write", async () => {
		await mount({ writeFails: true, onboarding: { pages: { welcome: "done" } } });
		await click("onboarding-skip");
		assert.ok(pageShown("access"), "a failed write stays on the page");
		assert.equal(query("onboarding-error") !== null, true);
		await click("onboarding-back");
		assert.ok(pageShown("welcome"));
		assert.equal(query("onboarding-error") === null, true, "no old error on the page before");
	});

	it("a second Next or a Skip while a write is in flight writes nothing, and the wizard moves one page", async () => {
		await mount({ writeHangs: true });
		await click("onboarding-next");
		assert.equal(onboardingWrites().length, 1);
		await click("onboarding-next");
		await click("onboarding-skip");
		assert.equal(onboardingWrites().length, 1, "one click, one write");
		assert.equal(disabled("onboarding-next"), true, "Next is off while the write is in flight");
		assert.equal(disabled("onboarding-skip"), true, "Skip is off while the write is in flight");
		await act(async () => { release(); });
		await settle();
		assert.ok(pageShown("access"));
		assert.equal(element("onboarding-step").textContent, "Step 2 of 5");
		assert.equal(onboardingWrites().length, 1);
	});

	it("Escape does not close the full-screen wizard and writes nothing", async () => {
		await mount();
		await escape();
		assert.equal(query("onboarding-wizard") !== null, true);
		assert.ok(pageShown("welcome"));
		assert.equal(writes.length, 0);
		assert.deepEqual(navigated, []);
	});

	it("Skip on the last page opens no lesson, also when the model slots are ready", async () => {
		await mount({ keyed: true, configured: true, onboarding: { pages: { welcome: "done", access: "done", models: "done", dictation: "done" } } });
		assert.ok(pageShown("lesson"));
		await click("onboarding-skip");
		assert.deepEqual(onboardingWrites().at(-1)?.body, { pages: { welcome: "done", access: "done", models: "done", dictation: "done", lesson: "skipped" } });
		assert.equal(query("onboarding-wizard") === null, true);
		assert.deepEqual(navigated, []);
	});

	it("model access: a key that fails its check shows the Providers row's message, and Next stays off", async () => {
		const refusal = "OPENROUTER_API_KEY must start with sk-or-";
		await mount({ keyRejected: refusal, onboarding: { pages: { welcome: "done" } } });
		await click("add-provider");
		await click("provider-option-openrouter");
		await typeInto("key-openrouter-input", "not-a-key");
		await click("key-openrouter-save");
		assert.deepEqual(writes.map((w) => w.path), ["/api/keys/OPENROUTER_API_KEY"], "no onboarding status for a refused key");
		assert.equal(element("key-openrouter-error").textContent, refusal);
		assert.ok(pageShown("access"));
		assert.equal(disabled("onboarding-next"), true);
		assert.equal(element("onboarding-needed").textContent, ONBOARDING_COPY.access.needed);
	});

	it("model access: a saved key turns Next on without a reload", async () => {
		await mount({ onboarding: { pages: { welcome: "done" } } });
		assert.equal(disabled("onboarding-next"), true);
		await click("add-provider");
		await click("provider-option-openrouter");
		await typeInto("key-openrouter-input", "fixture-key-value");
		await click("key-openrouter-save");
		assert.equal(disabled("onboarding-next"), false);
		assert.equal(query("onboarding-needed") === null, true);
		assert.equal(document.body.textContent?.includes("fixture-key-value"), false, "the wizard does not show the key");
	});

	it("model slots: a catalog that cannot load shows the setup flow's message and Retry; Next stays off", async () => {
		await mount({ catalogFails: true, onboarding: { pages: { welcome: "done", access: "skipped" } } });
		// The catalog is a module cache: drop an earlier test's copy.
		await act(async () => { notifySettingsSaved("keys"); });
		await settle();
		await click("settings-run-setup");
		await click("onboarding-next");
		await click("onboarding-skip");
		assert.ok(pageShown("models"));
		assert.equal(query("setup-catalog-error") !== null, true);
		assert.equal(disabled("onboarding-next"), true);
		catalogDown = false;
		await click("setup-retry");
		assert.equal(query("setup-catalog-error") === null, true);
		assert.ok(pageShown("models"));
	});

	it("model slots: a failed model save shows the setup flow's message, stores no status and stays on the page", async () => {
		const rec = RECOMMENDED_MODELS.openai!;
		const row = (id: string): ModelCatalogEntry => ({ ...model, id, name: id, provider: "openai" });
		await mount({ keyed: true, modelsWriteFails: true, models: [...new Set(Object.values(rec))].map(row), onboarding: { pages: { welcome: "done", access: "done" } } });
		await click("setup-save");
		assert.deepEqual(writes.map((w) => w.path), ["/api/settings/models"]);
		assert.ok(pageShown("models"));
		assert.equal(element("onboarding-page-models").textContent?.includes(SETUP_SAVE_FAILED), true);
		assert.equal(element("onboarding-page-models").textContent?.includes("fixture disk full"), false, "no server text on the page");
		assert.equal(disabled("onboarding-next"), true);
	});

	it("the phone page: Skip stores skipped for the phone and opens the lesson page", async () => {
		const PhonePairing = () => <button type="button" data-testid="fixture-phone">Phone Access…</button>;
		await mount({ slots: { PhonePairing }, onboarding: { pages: { welcome: "done", access: "skipped", models: "skipped", dictation: "done" } } });
		await click("onboarding-skip");
		assert.deepEqual(onboardingWrites().at(-1)?.body, { pages: { welcome: "done", access: "skipped", models: "skipped", dictation: "done", phone: "skipped" } });
		assert.ok(pageShown("lesson"));
		assert.equal(element("onboarding-step").textContent, "Step 6 of 6");
	});
});

describe("onboarding wizard: keys are masked (ADR 0001)", () => {
	const masked = (testid: string) => {
		const input = element(testid);
		assert.equal(input.getAttribute("type"), "password", `${testid} is a password field`);
		assert.equal(input.getAttribute("autocomplete"), "off", `${testid} has autocomplete off`);
		assert.equal(input.getAttribute("spellcheck"), "false", `${testid} has spellcheck off`);
	};

	it("model access: the new provider key field is a password field", async () => {
		await mount({ onboarding: { pages: { welcome: "done" } } });
		await click("add-provider");
		await click("provider-option-openrouter");
		masked("key-openrouter-input");
	});

	it("dictation: the Deepgram key field is a password field", async () => {
		await mount({ onboarding: { pages: { welcome: "done", access: "skipped", models: "skipped" } } });
		await click("key-deepgram_api_key-row");
		masked("key-deepgram_api_key-input");
	});
});

describe("onboarding wizard: review fixes", () => {
	const rec = RECOMMENDED_MODELS.openai!;
	const row = (id: string): ModelCatalogEntry => ({ ...model, id, name: id, provider: "openai" });

	it("the lesson page with a key but skipped models asks for models, not for model access", async () => {
		await mount({ keyed: true, onboarding: { pages: { welcome: "done", access: "done", models: "skipped", dictation: "skipped" } } });
		assert.ok(pageShown("lesson"));
		assert.equal(query("onboarding-no-access") === null, true, "the learner has a key");
		assert.equal(element("onboarding-no-models").textContent, ONBOARDING_COPY.lesson.noModels);
		assert.equal(element("onboarding-next").textContent, ONBOARDING_COPY.lesson.finish);
	});

	it("model slots: after a saved model choice and a failed status write, Save can run again", async () => {
		await mount({ keyed: true, writeFails: true, models: [...new Set(Object.values(rec))].map(row), onboarding: { pages: { welcome: "done", access: "done" } } });
		await click("setup-save");
		assert.equal(element("onboarding-error").textContent, ONBOARDING_COPY.saveFailed);
		assert.equal(disabled("setup-save"), false, "the learner can try again");
		const before = writes.length;
		await click("setup-save");
		assert.equal(writes.length > before, true, "a second Save writes again");
	});
});
