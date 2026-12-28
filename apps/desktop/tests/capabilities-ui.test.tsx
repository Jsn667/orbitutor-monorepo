/**
 * Capability gating in the shared settings UI with the desktop's slots
 * present: a map with the desktop-only features off hides them; the
 * desktop's own map (no provider: every capability on) keeps them.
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
import { DesktopSlots } from "../components/desktop-slots.tsx";

/** A capability map with the desktop-only features off and ChatGPT "coming
 * soon" (the web app's table, apps/web/server/capabilities.ts): the shared
 * UI hides the desktop's slots by capability, even when they are present. */
const GATED: Capabilities = {
	claudeCode: "off", chatgptSubscription: "coming-soon", copilotSubscription: "off", xaiSubscription: "off",
	communityPlugins: "off", phoneGateway: "off", autoUpdate: "off",
	corePlugins: "on", customEndpoint: "on", demoBrowserChecks: "on", dictation: "on", trash: "off",
};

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
		if (url === "/api/claude-code") return Response.json({ state: "not-found", version: null, minimumVersion: "2.1.259" });
		if (url === "/api/settings") return Response.json({ settings: { version: 1 } });
		if (url === "/api/subscriptions") return Response.json({ chatgpt: { available: false, pending: false, allowBackgroundUse: true, activeId: null, accounts: [], error: null }, native: [] });
		return Response.json({});
	};
}
async function mount(children: React.ReactNode, capabilities?: Capabilities) {
	serve();
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	const tree = <InteractionLayersProvider>{children}</InteractionLayersProvider>;
	await act(async () => root!.render(<DesktopSlots>{capabilities ? <CapabilitiesProvider capabilities={capabilities}>{tree}</CapabilitiesProvider> : tree}</DesktopSlots>));
}
/** Server-rendered with the desktop's slots (as its root layout does). */
const render = (node: React.ReactNode) => renderToStaticMarkup(<DesktopSlots>{node}</DesktopSlots>);
const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const navIds = (html: string) => [...html.matchAll(/data-testid="settings-nav-([^"]+)"/g)].map((m) => m[1]);
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined; requested.length = 0; globalThis.fetch = originalFetch; });

test("gated: Settings has no Community plugins section; Core plugins closes the management group", () => {
	const html = render(<CapabilitiesProvider capabilities={GATED}><SettingsDialogBody onClose={() => {}} /></CapabilitiesProvider>);
	assert.deepEqual(navIds(html), ["keys", "agent", "appearance", "graph", "keyboard", "general", "core-plugins"]);
	const nav = parseHTML(html).document.querySelector('[data-testid="settings-nav"]')!;
	assert.equal(nav.querySelectorAll("hr").length, 2, "one rule before the plugin group, one after it");
	assert(nav.querySelector('[data-testid="settings-nav-core-plugins"]')!.parentElement!.querySelector("hr:last-child"));
});

test("control: desktop Settings keeps Community plugins", () => {
	assert.deepEqual(navIds(render(<SettingsDialogBody onClose={() => {}} />)).slice(-2), ["core-plugins", "plugins"]);
});

test("gated: deep link to Community plugins lands on Core plugins", () => {
	const html = render(<CapabilitiesProvider capabilities={GATED}><SettingsDialogBody onClose={() => {}} initialSection="plugins" /></CapabilitiesProvider>);
	assert.match(html, /data-testid="section-core-plugins"/);
	assert.doesNotMatch(html, /section-plugins"|plugin-directory|plugin-install-help/);
	assert.match(html, /settings-nav-core-plugins[^>]*aria-current="true"/);
});

test("gated: Providers: no External CLI, no Copilot/Grok; ChatGPT is a 'Coming soon' row without a control", async () => {
	await mount(<KeysSection />, GATED);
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

test("control: desktop Providers keeps every subscription and External CLI", async () => {
	await mount(<KeysSection />);
	assert(byTest("claude-code-installation")?.closest('[data-testid="group-external-cli"]'));
	assert(byTest("chatgpt-connection") && byTest("github-copilot-connection") && byTest("xai-connection"));
	assert(!byTest("chatgpt-coming-soon"));
});

test("gated: Settings host never polls the subscription routes; desktop web does", async () => {
	await mount(<SettingsDialogProvider><span /></SettingsDialogProvider>, GATED);
	assert(!requested.includes("/api/subscriptions"));
	await act(async () => root?.unmount()); host?.remove(); requested.length = 0;
	await mount(<SettingsDialogProvider><span /></SettingsDialogProvider>);
	assert(requested.includes("/api/subscriptions"), "control: the web bridge polls on desktop-shaped web");
});

test("gated: setup dialog offers ChatGPT as 'Coming soon' only", () => {
	const props = { providers: [], provider: null, value: "", saving: false, error: null, menuOpen: false, onToggleMenu() {}, onPick() {}, onValue() {}, onSave() {}, menuAnchor: { current: null } };
	const html = renderToStaticMarkup(<DesktopSlots><CapabilitiesProvider capabilities={GATED}><SetupKeysBody {...props} /></CapabilitiesProvider></DesktopSlots>);
	assert.match(html, /data-testid="chatgpt-coming-soon"/);
	assert.doesNotMatch(html, /chatgpt-login|github-copilot-connection|xai-connection/);
});
