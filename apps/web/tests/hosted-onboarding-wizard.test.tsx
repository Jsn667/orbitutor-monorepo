/**
 * The onboarding wizard (slice L7) in the web app: the shared wizard with the
 * web app's facts, slots and capability map, as its root layout renders them.
 * The web app shows no phone page and no ChatGPT sign-in (the capability is
 * "coming soon"). Fetch is wholly stubbed: no key or setting is written.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { CapabilitiesProvider, type Capabilities } from "@orbitutor/ui/components/capabilities.tsx";
import { InteractionLayersProvider } from "@orbitutor/ui/components/interaction-layers.tsx";
import { OnboardingHost } from "@orbitutor/ui/components/onboarding/onboarding-wizard.tsx";
import { NewSession } from "@orbitutor/ui/components/new-session.tsx";
import { ServerEventsProvider, type NotifySource } from "@orbitutor/ui/components/server-events.tsx";
import { SettingsDialogBody } from "@orbitutor/ui/components/settings/settings-dialog.tsx";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { installModalDom } from "@orbitutor/ui/testing/modal-dom.ts";
import { capabilityStates } from "../server/capabilities.ts";
import { HostedAppFacts } from "../components/hosted-app-facts.tsx";

const WEB: Capabilities = capabilityStates();

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
	// New session measures its composer; linkedom has no layout.
	ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
});
installModalDom(dom);
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
const writes: string[] = [];

const ALL_DONE = { pages: { welcome: "done", access: "done", models: "done", dictation: "done", lesson: "done" } };
const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent() {} });
const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };

async function mount(page?: React.ReactNode, onboarding?: unknown) {
	globalThis.fetch = async (input, init) => {
		const path = new URL(String(input), "http://localhost").pathname;
		if ((init?.method ?? "GET") !== "GET") {
			writes.push(path);
			assert.equal(path, "/api/settings/onboarding", "the wizard writes only its own section here");
			return Response.json({ settings: { version: 1, onboarding: JSON.parse(String(init?.body)) } });
		}
		if (path === "/api/settings") return Response.json({ settings: { version: 1, ...(onboarding ? { onboarding } : {}) } });
		if (path === "/api/keys") return Response.json({ providers: [{ id: "openai", envVar: "OPENAI_API_KEY", label: "OpenAI" }], keys: [] });
		if (path === "/api/models") return Response.json({ providers: [{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: false }], models: [], slots: { strong: null, cheap: null, vision: null } });
		return Response.json({});
	};
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(
		<CapabilitiesProvider capabilities={WEB}><HostedAppFacts><InteractionLayersProvider>
			<AppRouterContext.Provider value={router}><PathnameContext.Provider value="/chat/new"><ServerEventsProvider connect={connect}>
				{page}
				<OnboardingHost navigate={() => {}} />
			</ServerEventsProvider></PathnameContext.Provider></AppRouterContext.Provider>
		</InteractionLayersProvider></HostedAppFacts></CapabilitiesProvider>,
	));
	for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function click(id: string) {
	const target = byTest(id);
	assert.ok(target, `expected ${id}`);
	await act(async () => { target.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true })); });
	for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined; writes.length = 0; globalThis.fetch = originalFetch; });

test("a first-time web user gets the wizard with five pages: no phone page", async () => {
	await mount();
	assert.ok(byTest("onboarding-wizard"));
	assert.equal(byTest("onboarding-step")?.textContent, "Step 1 of 5");
});

test("model access in the web app shows API keys and ChatGPT only as coming soon, with no sign-in", async () => {
	await mount();
	await click("onboarding-next");
	assert.deepEqual(writes, ["/api/settings/onboarding"]);
	assert.ok(byTest("onboarding-page-access"));
	assert.ok(byTest("group-provider-keys"));
	assert.equal(byTest("chatgpt-coming-soon-status")?.textContent, "Coming soon");
	assert.equal(byTest("chatgpt-connection") === null, true, "no ChatGPT sign-in control in the web app");
});

test("the web app's last page after dictation is the first lesson (no phone page)", async () => {
	await mount();
	for (const id of ["onboarding-next", "onboarding-skip", "onboarding-skip", "onboarding-skip"]) await click(id);
	assert.ok(byTest("onboarding-page-lesson"));
	assert.equal(byTest("onboarding-page-phone") === null, true);
});

test("after the learner skips the wizard, New session shows the shared setup gate, not a second first-run screen", async () => {
	await mount(<NewSession initialConfigured={false} />);
	assert.ok(byTest("onboarding-wizard"));
	for (let i = 0; i < 5; i++) await click("onboarding-skip");
	assert.equal(byTest("onboarding-wizard") === null, true);
	assert.ok(byTest("composer"), "the composer of a new lesson shows");
	assert.ok(byTest("setup-cta-keys"), "the setup gate asks for a key");
});

test("Run setup again in Settings closes Settings and opens the wizard at its first page", async () => {
	let closed = 0;
	await mount(<SettingsDialogBody onClose={() => { closed++; }} />, ALL_DONE);
	assert.equal(byTest("onboarding-wizard") === null, true);
	await click("settings-run-setup");
	assert.equal(closed, 1);
	assert.ok(byTest("onboarding-page-welcome"));
	assert.equal(byTest("onboarding-step")?.textContent, "Step 1 of 5");
});
