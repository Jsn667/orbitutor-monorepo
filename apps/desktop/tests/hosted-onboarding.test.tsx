/**
 * Hosted onboarding (WS10): the key → verify → fill pipeline, the screen's
 * states, the disabled "Connect ChatGPT — Coming soon", and that the desktop
 * never sees any of it. Fetch is wholly stubbed: nothing is written anywhere.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { RECOMMENDED_MODELS, type ModelCatalogEntry, type ModelsSettings } from "@orbitutor/core";
import { HostedOnboarding, ONBOARDING_COPY, featuredProviders, onboardingError, runOnboardingKey } from "@orbitutor/ui/components/hosted/onboarding.tsx";
import { HostedProvider, useHosted } from "@orbitutor/ui/components/hosted/hosted-context.tsx";
import { CapabilitiesProvider, type Capabilities } from "@orbitutor/ui/components/capabilities.tsx";
import { InteractionLayersProvider } from "@orbitutor/ui/components/interaction-layers.tsx";
import { onSettingsSaved, type SettingsSection } from "@orbitutor/ui/components/settings-signal.ts";
import { installModalDom } from "@orbitutor/ui/testing/modal-dom.ts";
import { capabilityStates } from "../src/server/hosted/capabilities.ts";

process.env.ORBITUTOR_HOSTED = "1";
const HOSTED: Capabilities = capabilityStates();
delete process.env.ORBITUTOR_HOSTED;

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	localStorage: { getItem: () => null, setItem() {} },
});
installModalDom(dom);
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(dom.window, { getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, rangeCount: 0 }) });

const OPENAI = { id: "openai", envVar: "OPENAI_API_KEY", label: "OpenAI" };
const GROQ = { id: "groq", envVar: "GROQ_API_KEY", label: "Groq" };
const KEY = "sk-test-0123456789abcdef";

function entry(provider: string, id: string, input: ("text" | "image")[] = ["text", "image"]): ModelCatalogEntry {
	return { id, name: id, provider, reasoning: true, input, supportedLevels: ["off", "low", "medium", "high"], cost: null, contextWindow: 1000, maxTokens: 100 };
}
const openaiModels = [...new Set(Object.values(RECOMMENDED_MODELS.openai!))].map((id) => entry("openai", id));

interface Call { path: string; method: string; body: unknown }
/** A fetch double: per-route responders, every call recorded. */
function fakeFetch(routes: Record<string, (call: Call) => Response | Promise<Response>>) {
	const calls: Call[] = [];
	const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const path = new URL(String(input), "http://localhost").pathname;
		const call = { path, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null };
		calls.push(call);
		const handler = routes[`${call.method} ${path}`];
		if (!handler) throw new Error(`unexpected ${call.method} ${path}`);
		return handler(call);
	}) as typeof fetch;
	return { f, calls };
}
const catalog = (providers: { id: string; keyPresent: boolean }[], models: ModelCatalogEntry[]) =>
	() => Response.json({ providers: providers.map((p) => ({ ...p, envVar: "" })), models, slots: { strong: null, cheap: null, vision: null } });

describe("runOnboardingKey", () => {
	it("a bad paste never reaches the server", async () => {
		const { f, calls } = fakeFetch({});
		assert.deepEqual(await runOnboardingKey(OPENAI, "short key", f), { kind: "shape" });
		assert.deepEqual(await runOnboardingKey(OPENAI, "abc", f), { kind: "shape" });
		assert.equal(calls.length, 0);
	});

	it("saves the trimmed key, checks the catalog, then writes the recommended slots", async () => {
		const steps: string[] = [];
		const { f, calls } = fakeFetch({
			"PUT /api/keys/OPENAI_API_KEY": () => Response.json({ status: {} }),
			"GET /api/models": catalog([{ id: "openai", keyPresent: true }], openaiModels),
			"PUT /api/settings/models": () => Response.json({ ok: true }),
		});
		const outcome = await runOnboardingKey(OPENAI, `  ${KEY}  `, f, (s) => steps.push(s));
		assert.equal(outcome.kind, "filled");
		assert.deepEqual(steps, ["saving", "checking", "filling"]);
		assert.deepEqual(calls[0]!.body, { value: KEY });
		const models = calls[2]!.body as ModelsSettings;
		for (const slot of ["strong", "cheap", "vision"] as const) {
			assert.deepEqual(models[slot]!.model, { provider: "openai", id: RECOMMENDED_MODELS.openai![slot] });
			assert.ok(models[slot]!.thinkingLevel, "a thinking level is populated like the setup pickers do");
		}
	});

	it("maps a 400 to rejected, other failures to save-failed", async () => {
		const rejected = fakeFetch({ "PUT /api/keys/OPENAI_API_KEY": () => Response.json({ error: "OPENAI_API_KEY must be…" }, { status: 400 }) });
		assert.deepEqual(await runOnboardingKey(OPENAI, KEY, rejected.f), { kind: "rejected" });
		const broken = fakeFetch({ "PUT /api/keys/OPENAI_API_KEY": () => new Response("boom", { status: 500 }) });
		assert.deepEqual(await runOnboardingKey(OPENAI, KEY, broken.f), { kind: "save-failed" });
		const offline = fakeFetch({ "PUT /api/keys/OPENAI_API_KEY": () => { throw new Error("offline"); } });
		assert.deepEqual(await runOnboardingKey(OPENAI, KEY, offline.f), { kind: "save-failed" });
	});

	it("is unverified when the catalog does not show the provider connected with models", async () => {
		for (const models of [() => new Response("", { status: 500 }), catalog([{ id: "openai", keyPresent: false }], openaiModels), catalog([{ id: "openai", keyPresent: true }], [])]) {
			const { f, calls } = fakeFetch({ "PUT /api/keys/OPENAI_API_KEY": () => Response.json({}), "GET /api/models": models });
			assert.deepEqual(await runOnboardingKey(OPENAI, KEY, f), { kind: "unverified" });
			assert.ok(!calls.some((c) => c.path === "/api/settings/models"), "no model write without a verified key");
		}
	});

	it("falls back to the pickers with no recommendation or catalog drift, never a partial fill", async () => {
		const groq = fakeFetch({ "PUT /api/keys/GROQ_API_KEY": () => Response.json({}), "GET /api/models": catalog([{ id: "groq", keyPresent: true }], [entry("groq", "some-model")]) });
		assert.deepEqual(await runOnboardingKey(GROQ, KEY, groq.f), { kind: "pick" });
		const drift = fakeFetch({ "PUT /api/keys/OPENAI_API_KEY": () => Response.json({}), "GET /api/models": catalog([{ id: "openai", keyPresent: true }], openaiModels.slice(0, 1)) });
		assert.deepEqual(await runOnboardingKey(OPENAI, KEY, drift.f), { kind: "pick" });
		assert.ok(!drift.calls.some((c) => c.path === "/api/settings/models"));
	});

	it("a failed model write sends the user to the pickers", async () => {
		const { f } = fakeFetch({
			"PUT /api/keys/OPENAI_API_KEY": () => Response.json({}),
			"GET /api/models": catalog([{ id: "openai", keyPresent: true }], openaiModels),
			"PUT /api/settings/models": () => new Response("", { status: 500 }),
		});
		assert.deepEqual(await runOnboardingKey(OPENAI, KEY, f), { kind: "fill-failed" });
	});

	it("errors are the screen's own copy", () => {
		assert.equal(onboardingError({ kind: "rejected" }), ONBOARDING_COPY.errors.rejected);
		assert.equal(onboardingError({ kind: "pick" }), null);
		assert.equal(onboardingError({ kind: "filled", models: {} }), null);
	});

	it("features only providers with a recommendation", () => {
		assert.deepEqual(featuredProviders([GROQ, OPENAI]).map((p) => p.id), ["openai"]);
	});
});

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(async () => {
	await act(async () => root?.unmount());
	host?.remove();
	root = undefined;
	host = undefined;
	globalThis.fetch = originalFetch;
});

async function mount(node: React.ReactNode, routes: Parameters<typeof fakeFetch>[0]) {
	const fake = fakeFetch({ "GET /api/keys": () => Response.json({ providers: [GROQ, OPENAI], keys: [] }), ...routes });
	globalThis.fetch = fake.f;
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<CapabilitiesProvider capabilities={HOSTED}><InteractionLayersProvider>{node}</InteractionLayersProvider></CapabilitiesProvider>));
	return fake;
}
const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function click(el: HTMLElement) { await act(async () => { el.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true })); }); }
async function type(el: HTMLInputElement, value: string) {
	// React loaded before this DOM: its legacy change detection reads the
	// value on keyup (see modal-dom.ts).
	await act(async () => {
		el.focus();
		// The prototype's setter: React's per-node value tracker must see a change.
		let proto = Object.getPrototypeOf(el);
		while (proto && !Object.getOwnPropertyDescriptor(proto, "value")) proto = Object.getPrototypeOf(proto);
		Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		el.dispatchEvent(new dom.window.Event("keyup", { bubbles: true }));
	});
}
async function submit() {
	await act(async () => { byTest("onboarding-continue")!.closest("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
	await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

describe("HostedOnboarding screen", () => {
	it("shows the featured providers and a disabled Connect ChatGPT — Coming soon", async () => {
		await mount(<HostedOnboarding />, {});
		assert.ok(byTest("onboarding-provider-openai"));
		assert.equal(byTest("onboarding-provider-groq"), null, "providers without a recommendation sit behind Other");
		assert.ok(byTest("onboarding-provider-other"));
		const chatgpt = byTest("onboarding-chatgpt") as HTMLButtonElement;
		assert.ok(chatgpt.disabled);
		assert.match(chatgpt.textContent ?? "", /Connect ChatGPT/);
		assert.equal(byTest("onboarding-chatgpt-status")!.textContent, "Coming soon");
		assert.equal(byTest("onboarding-key-input"), null, "the key field waits for a provider");
	});

	it("hides ChatGPT when the capability is off", () => {
		const html = renderToStaticMarkup(<CapabilitiesProvider capabilities={{ ...HOSTED, chatgptSubscription: "off" }}><InteractionLayersProvider><HostedOnboarding /></InteractionLayersProvider></CapabilitiesProvider>);
		assert.doesNotMatch(html, /onboarding-chatgpt/);
	});

	it("a filled key signals keys + models and calls onDone", async () => {
		const signals: SettingsSection[] = [];
		const off = onSettingsSaved((s) => signals.push(s));
		let done = 0;
		await mount(<HostedOnboarding onDone={() => { done++; }} />, {
			"PUT /api/keys/OPENAI_API_KEY": () => Response.json({}),
			"GET /api/models": catalog([{ id: "openai", keyPresent: true }], openaiModels),
			"PUT /api/settings/models": () => Response.json({ ok: true }),
		});
		await click(byTest("onboarding-provider-openai")!);
		const input = byTest("onboarding-key-input") as HTMLInputElement;
		assert.equal(input.type, "password");
		await type(input, KEY);
		await submit();
		off();
		assert.equal(done, 1);
		assert.deepEqual(signals, ["keys", "models"]);
		assert.equal(byTest("onboarding-status")!.textContent, ONBOARDING_COPY.done);
		assert.equal(byTest("onboarding-error"), null);
	});

	it("a refused key shows the screen's copy, never the server's text", async () => {
		await mount(<HostedOnboarding />, {
			"PUT /api/keys/OPENAI_API_KEY": () => Response.json({ error: "OPENAI_API_KEY must be at least 12 characters" }, { status: 400 }),
		});
		await click(byTest("onboarding-provider-openai")!);
		await type(byTest("onboarding-key-input") as HTMLInputElement, KEY);
		await submit();
		assert.equal(byTest("onboarding-error")!.textContent, ONBOARDING_COPY.errors.rejected);
		assert.doesNotMatch(document.body.textContent ?? "", /OPENAI_API_KEY/);
		assert.equal((byTest("onboarding-continue") as HTMLButtonElement).disabled, false, "the user can retry");
	});

	it("a bad paste is caught on the client", async () => {
		const fake = await mount(<HostedOnboarding />, {});
		await click(byTest("onboarding-provider-openai")!);
		await type(byTest("onboarding-key-input") as HTMLInputElement, "has space inside");
		await submit();
		assert.equal(byTest("onboarding-error")!.textContent, ONBOARDING_COPY.errors.shape);
		assert.ok(!fake.calls.some((c) => c.method === "PUT"));
	});

	it("no recommendation opens the model pickers with the key saved", async () => {
		const signals: SettingsSection[] = [];
		const off = onSettingsSaved((s) => signals.push(s));
		await mount(<HostedOnboarding />, {
			"PUT /api/keys/OPENAI_API_KEY": () => Response.json({}),
			"GET /api/models": catalog([{ id: "openai", keyPresent: true }], [entry("openai", "not-recommended")]),
		});
		await click(byTest("onboarding-provider-openai")!);
		await type(byTest("onboarding-key-input") as HTMLInputElement, KEY);
		await submit();
		off();
		assert.deepEqual(signals, ["keys"]);
		assert.ok(byTest("setup-dialog"), "the ordinary model pickers open");
	});
});

describe("desktop untouched", () => {
	function Probe() { return <span data-testid="hosted-probe">{String(useHosted())}</span>; }
	it("useHosted is false without the provider and true inside it", () => {
		assert.match(renderToStaticMarkup(<Probe />), />false</);
		assert.match(renderToStaticMarkup(<HostedProvider hosted><Probe /></HostedProvider>), />true</);
		assert.match(renderToStaticMarkup(<HostedProvider hosted={false}><Probe /></HostedProvider>), />false</);
	});
});
