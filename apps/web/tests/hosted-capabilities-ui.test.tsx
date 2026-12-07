/**
 * The web app's settings UI: the shared screens with the web app's facts,
 * slots (hosted-app-facts.tsx) and capability map (server/capabilities.ts),
 * as its root layout renders them. The same gating with the desktop's slots
 * present is apps/desktop/tests/capabilities-ui.test.tsx.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { CapabilitiesProvider, type Capabilities } from "@orbitutor/ui/components/capabilities.tsx";
import { SettingsDialogBody, SettingsDialogProvider } from "@orbitutor/ui/components/settings/settings-dialog.tsx";
import { KeysSection } from "@orbitutor/ui/components/settings/keys-section.tsx";
import { SetupKeysBody } from "@orbitutor/ui/components/setup-dialog.tsx";
import { InteractionLayersProvider } from "@orbitutor/ui/components/interaction-layers.tsx";
import { installModalDom } from "@orbitutor/ui/testing/modal-dom.ts";
import { capabilityStates } from "../server/capabilities.ts";
import { HostedAppFacts } from "../components/hosted-app-facts.tsx";

const WEB: Capabilities = capabilityStates();

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true, localStorage: { getItem: () => null, setItem() {} } });
installModalDom(dom);
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
const requested: string[] = [];
function serve() {
	globalThis.fetch = async (input) => {
		const url = String(input);
		requested.push(url);
		if (url === "/api/keys") return Response.json({ providers: [{ id: "openai", envVar: "OPENAI_API_KEY", label: "OpenAI" }], keys: [] });
		if (url === "/api/settings") return Response.json({ settings: { version: 1 } });
		return Response.json({});
	};
}
/** The layout's wrapping: the capability map, then the web app's facts and slots. */
const web = (node: React.ReactNode) => <CapabilitiesProvider capabilities={WEB}><HostedAppFacts>{node}</HostedAppFacts></CapabilitiesProvider>;
async function mount(children: React.ReactNode) {
	serve();
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(web(<InteractionLayersProvider>{children}</InteractionLayersProvider>)));
}
const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const navIds = (html: string) => [...html.matchAll(/data-testid="settings-nav-([^"]+)"/g)].map((m) => m[1]);
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined; requested.length = 0; globalThis.fetch = originalFetch; });

test("Settings has no General (nothing of the web app's there) and no Community plugins; Core plugins closes the management group", () => {
	const html = renderToStaticMarkup(web(<SettingsDialogBody onClose={() => {}} />));
	assert.deepEqual(navIds(html), ["keys", "agent", "appearance", "graph", "keyboard", "core-plugins"]);
	const nav = parseHTML(html).document.querySelector('[data-testid="settings-nav"]')!;
	assert.equal(nav.querySelectorAll("hr").length, 2, "one rule before the plugin group, one after it");
	assert(nav.querySelector('[data-testid="settings-nav-core-plugins"]')!.parentElement!.querySelector("hr:last-child"));
});

test("a deep link to Community plugins lands on Core plugins; one to General lands on Providers", () => {
	const html = renderToStaticMarkup(web(<SettingsDialogBody onClose={() => {}} initialSection="plugins" />));
	assert.match(html, /data-testid="section-core-plugins"/);
	assert.doesNotMatch(html, /section-plugins"|plugin-directory|plugin-install-help/);
	assert.match(html, /settings-nav-core-plugins[^>]*aria-current="true"/);
	const general = renderToStaticMarkup(web(<SettingsDialogBody onClose={() => {}} initialSection="general" />));
	assert.match(general, /settings-nav-keys[^>]*aria-current="true"/);
	assert.doesNotMatch(general, /settings-nav-general|section-general/);
});

test("Providers: no External CLI, no Copilot/Grok; ChatGPT is a 'Coming soon' row without a control", async () => {
	await mount(<KeysSection />);
	const headings = [...document.querySelectorAll('[data-testid^="group-"] > p')].map((el) => el.textContent);
	assert.deepEqual(headings, ["Model API keys", "Subscriptions", "Dictation", "Search"]);
	assert(!byTest("claude-code-installation"));
	assert(!byTest("github-copilot-connection") && !byTest("xai-connection") && !byTest("chatgpt-connection"));
	const row = byTest("chatgpt-coming-soon");
	assert(row);
	assert(row.closest('[data-testid="group-subscriptions"]'));
	assert.equal(row.textContent, "ChatGPTComing soon");
	assert.equal(row.querySelectorAll("button, input, select, a").length, 0, "no dead control");
	assert(!requested.includes("/api/claude-code"), "never probes Claude Code");
});

test("the Settings host never polls the subscription routes", async () => {
	await mount(<SettingsDialogProvider><span /></SettingsDialogProvider>);
	assert(!requested.includes("/api/subscriptions"));
});

test("the setup dialog offers ChatGPT as 'Coming soon' only", () => {
	const props = { providers: [], provider: null, value: "", saving: false, error: null, menuOpen: false, onToggleMenu() {}, onPick() {}, onValue() {}, onSave() {}, menuAnchor: { current: null } };
	const html = renderToStaticMarkup(web(<SetupKeysBody {...props} />));
	assert.match(html, /data-testid="chatgpt-coming-soon"/);
	assert.doesNotMatch(html, /chatgpt-login|github-copilot-connection|xai-connection/);
});
