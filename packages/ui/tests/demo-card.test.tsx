/**
 * The demo card and the network block (packages/core/src/demo-sandbox.ts):
 * the frame shows the guarded page, and a blocked demo gives a plain message
 * with no technical text.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { demoSandboxPage } from "@orbitutor/core/demo-sandbox";
import { DemoOutputCard } from "../src/components/artifacts/demo-card.tsx";
import { ChatActionsContext } from "../src/components/chat.tsx";
import { installModalDom } from "./helpers/modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
after(installModalDom(dom));

const html = "<!doctype html><p>hi</p>";
let root: Root | undefined;
afterEach(async () => { await act(async () => root?.unmount()); });

async function card() {
	const sent: string[] = [];
	const asked: unknown[] = [];
	const frameWindow = { postMessage: (data: unknown) => void asked.push(data) };
	Object.defineProperty(dom.window.HTMLElement.prototype, "contentWindow", { configurable: true, get: () => frameWindow });
	const host = dom.document.createElement("div");
	dom.document.body.append(host);
	root = createRoot(host as unknown as Element);
	const actions = { chatId: "c", sendText: (text: string) => void sent.push(text) } as unknown as React.ContextType<typeof ChatActionsContext>;
	await act(async () => root!.render(
		<ChatActionsContext.Provider value={actions}><DemoOutputCard output={{ title: "Waves", html, tested: true }} /></ChatActionsContext.Provider>,
	));
	const frame = host.querySelector("iframe")!;
	const post = (data: unknown, source: unknown = frameWindow) => act(async () => {
		dom.window.dispatchEvent(Object.assign(new dom.window.Event("message"), { data, source }));
	});
	const chip = () => host.querySelector('[data-testid="demo-error-chip"]')?.textContent ?? null;
	const send = () => act(async () => { host.querySelector('[data-testid="demo-error-send"]')!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
	return { asked, frame, post, chip, send, sent };
}

it("shows the guarded page in a frame that can only run scripts", async () => {
	const { asked, frame, chip } = await card();
	assert.deepEqual(asked, [{ type: "demo-hello" }], "asks for the messages from before the card listened");
	assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
	assert.equal(frame.getAttribute("srcdoc"), demoSandboxPage(html));
	assert.equal(chip(), null);
});

it("explains a blocked demo in plain words, also when an error came first", async () => {
	const { post, chip, send, sent } = await card();
	await post({ type: "demo-blocked" }, {});
	assert.equal(chip(), null, "only the demo's own frame can report");
	await post({ type: "demo-error", message: "d3 is not defined" });
	assert.match(chip()!, /threw an error.*d3 is not defined/);
	await post({ type: "demo-blocked" });
	assert.match(chip()!, /does not work here.*data from the internet/);
	assert.doesNotMatch(chip()!, /d3|Content Security|threw/);
	await send();
	assert.equal(sent.length, 1);
	assert.match(sent[0]!, /^The demo "Waves" does not work.*data inside the demo\.$/);
});
