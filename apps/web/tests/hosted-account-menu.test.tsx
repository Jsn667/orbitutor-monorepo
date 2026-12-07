/**
 * The hosted account menu (WS10): identity from the session, sign out,
 * export, delete with typed confirmation, graceful handling of WS11's routes
 * being absent, and the phone-width sidebar drawer. Fetch is wholly stubbed.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { ACCOUNT_COPY, AccountMenu, accountActionError, deleteConfirmed, initials } from "../components/hosted/account-menu.tsx";
import { HostedProvider, sessionUserFromBody } from "../components/hosted/hosted-context.tsx";
import { HostedAppFacts } from "../components/hosted/hosted-app-facts.tsx";
import { DRAWER_BELOW, SidebarProvider, useSidebar } from "@orbitutor/ui/components/sidebar.tsx";
import { InteractionLayersProvider } from "@orbitutor/ui/components/interaction-layers.tsx";
import { installModalDom } from "@orbitutor/ui/testing/modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
const storage = new Map<string, string>();
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); } },
});
installModalDom(dom);
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(dom.window, { getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, rangeCount: 0 }) });
Object.assign(dom.window, { localStorage: (globalThis as { localStorage: unknown }).localStorage });

interface Call { path: string; method: string; headers: Record<string, string> }
const originalFetch = globalThis.fetch;
let calls: Call[] = [];
function serve(routes: Record<string, () => Response>) {
	calls = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const path = new URL(String(input), "http://localhost").pathname;
		const call = { path, method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string> };
		calls.push(call);
		const handler = routes[`${call.method} ${path}`];
		return handler ? handler() : new Response("not found", { status: 404 });
	}) as typeof fetch;
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(async () => {
	await act(async () => root?.unmount());
	host?.remove();
	root = undefined;
	host = undefined;
	globalThis.fetch = originalFetch;
});
async function mount(node: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>));
	await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function click(el: HTMLElement) {
	await act(async () => { el.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true })); });
	await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
async function type(el: HTMLInputElement, value: string) {
	await act(async () => {
		el.focus();
		let proto = Object.getPrototypeOf(el);
		while (proto && !Object.getOwnPropertyDescriptor(proto, "value")) proto = Object.getPrototypeOf(proto);
		Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		el.dispatchEvent(new dom.window.Event("keyup", { bubbles: true }));
	});
}
const SESSION = { session: { id: "s1" }, user: { id: "u1", name: "Ada Lovelace", email: "ada@example.com", image: null } };

describe("pure helpers", () => {
	it("reads Better Auth's get-session body", () => {
		assert.deepEqual(sessionUserFromBody(SESSION), { name: "Ada Lovelace", email: "ada@example.com", image: null });
		assert.equal(sessionUserFromBody(null), null);
		assert.equal(sessionUserFromBody({ session: null, user: null }), null);
	});
	it("initials fall back from name to email", () => {
		assert.equal(initials({ name: "Ada Lovelace", email: null, image: null }), "AL");
		assert.equal(initials({ name: null, email: "grace.hopper@example.com", image: null }), "GH");
		assert.equal(initials(null), "?");
	});
	it("typed confirmation must match the phrase", () => {
		assert.equal(deleteConfirmed("", "ada@example.com"), false);
		assert.equal(deleteConfirmed("ada@", "ada@example.com"), false);
		assert.equal(deleteConfirmed("  ADA@example.com ", "ada@example.com"), true);
	});
	it("404s say the feature is not available yet; never server text", () => {
		assert.equal(accountActionError("export", 404), ACCOUNT_COPY.errors.exportMissing);
		assert.equal(accountActionError("export", 500), ACCOUNT_COPY.errors.export);
		assert.equal(accountActionError("delete", 404), ACCOUNT_COPY.errors.deleteMissing);
		assert.equal(accountActionError("delete", null), ACCOUNT_COPY.errors.delete);
		assert.equal(accountActionError("signOut", 500), ACCOUNT_COPY.errors.signOut);
	});
});

describe("AccountMenu", () => {
	it("shows the session's name and email (read from get-session)", async () => {
		serve({ "GET /api/auth/get-session": () => Response.json(SESSION) });
		await mount(<AccountMenu navigate={() => {}} />);
		assert.equal(byTest("account-name")!.textContent, "Ada Lovelace");
		assert.equal(byTest("account-avatar-initials")!.textContent, "AL");
		await click(byTest("account-menu-trigger")!);
		assert.equal(byTest("account-email")!.textContent, "ada@example.com");
	});

	it("uses the layout's user without fetching the session", async () => {
		serve({});
		await mount(<HostedProvider hosted user={{ name: null, email: "x@example.com", image: "https://img.example/a.png" }}><AccountMenu navigate={() => {}} /></HostedProvider>);
		assert.equal(byTest("account-name")!.textContent, "x@example.com");
		assert.ok(byTest("account-avatar-image"));
		assert.ok(!calls.some((c) => c.path === "/api/auth/get-session"));
	});

	it("sign out POSTs to Better Auth, then goes to /sign-in", async () => {
		const went: string[] = [];
		serve({ "GET /api/auth/get-session": () => Response.json(SESSION), "POST /api/auth/sign-out": () => Response.json({ success: true }) });
		await mount(<AccountMenu navigate={(u) => went.push(u)} />);
		await click(byTest("account-menu-trigger")!);
		await click(byTest("account-sign-out")!);
		assert.ok(calls.some((c) => c.method === "POST" && c.path === "/api/auth/sign-out"));
		assert.deepEqual(went, ["/sign-in"]);
	});

	it("a failed sign out stays put with the app's copy", async () => {
		const went: string[] = [];
		serve({ "GET /api/auth/get-session": () => Response.json(SESSION), "POST /api/auth/sign-out": () => Response.json({ message: "internal" }, { status: 500 }) });
		await mount(<AccountMenu navigate={(u) => went.push(u)} />);
		await click(byTest("account-menu-trigger")!);
		await click(byTest("account-sign-out")!);
		assert.deepEqual(went, []);
		assert.equal(byTest("account-error")!.textContent, ACCOUNT_COPY.errors.signOut);
	});

	it("export before WS11's route exists says it is not available yet", async () => {
		serve({ "GET /api/auth/get-session": () => Response.json(SESSION) });
		await mount(<AccountMenu navigate={() => {}} />);
		await click(byTest("account-menu-trigger")!);
		await click(byTest("account-export")!);
		assert.ok(calls.some((c) => c.path === "/api/account/export"));
		assert.equal(byTest("account-error")!.textContent, ACCOUNT_COPY.errors.exportMissing);
	});

	it("export downloads the archive", async () => {
		const clicked: string[] = [];
		const anchorClick = dom.window.HTMLElement.prototype.click;
		dom.window.HTMLElement.prototype.click = function (this: HTMLElement) { clicked.push(this.getAttribute("download") ?? ""); };
		const created = URL.createObjectURL, revoked = URL.revokeObjectURL;
		URL.createObjectURL = () => "blob:fixture";
		URL.revokeObjectURL = () => {};
		try {
			serve({
				"GET /api/auth/get-session": () => Response.json(SESSION),
				"GET /api/account/export": () => new Response("zip", { headers: { "content-disposition": 'attachment; filename="orbitutor-ada.zip"' } }),
			});
			await mount(<AccountMenu navigate={() => {}} />);
			await click(byTest("account-menu-trigger")!);
			await click(byTest("account-export")!);
			assert.deepEqual(clicked, ["orbitutor-ada.zip"]);
			assert.equal(byTest("account-error"), null);
		} finally {
			dom.window.HTMLElement.prototype.click = anchorClick;
			URL.createObjectURL = created;
			URL.revokeObjectURL = revoked;
		}
	});

	it("delete needs the typed phrase, then POSTs and goes to /sign-in", async () => {
		const went: string[] = [];
		serve({ "GET /api/auth/get-session": () => Response.json(SESSION), "POST /api/account/delete": () => Response.json({ ok: true }) });
		await mount(<AccountMenu navigate={(u) => went.push(u)} />);
		await click(byTest("account-menu-trigger")!);
		await click(byTest("account-delete")!);
		assert.ok(byTest("delete-account-dialog"));
		const confirm = byTest("delete-account-confirm") as HTMLButtonElement;
		assert.equal(confirm.disabled, true, "disabled until the phrase is typed");
		await type(byTest("delete-account-input") as HTMLInputElement, "delete");
		assert.equal(confirm.disabled, true);
		await type(byTest("delete-account-input") as HTMLInputElement, SESSION.user.email);
		assert.equal(confirm.disabled, false);
		assert.ok(!calls.some((c) => c.path === "/api/account/delete"), "nothing is deleted before confirming");
		await act(async () => { confirm.closest("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
		await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
		assert.ok(calls.some((c) => c.method === "POST" && c.path === "/api/account/delete"));
		const sent = calls.find((c) => c.path === "/api/account/delete") as { body?: unknown } | undefined;
		if (sent && "body" in sent && typeof sent.body === "string") assert.deepEqual(JSON.parse(sent.body), { confirm: SESSION.user.email });
		assert.deepEqual(went, ["/sign-in"]);
	});

	it("delete before WS11's route exists keeps the dialog open with the app's copy", async () => {
		const went: string[] = [];
		serve({ "GET /api/auth/get-session": () => Response.json(SESSION) });
		await mount(<AccountMenu navigate={(u) => went.push(u)} />);
		await click(byTest("account-menu-trigger")!);
		await click(byTest("account-delete")!);
		await type(byTest("delete-account-input") as HTMLInputElement, SESSION.user.email);
		await act(async () => { byTest("delete-account-confirm")!.closest("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
		await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
		assert.deepEqual(went, []);
		assert.equal(byTest("delete-account-error")!.textContent, ACCOUNT_COPY.errors.deleteMissing);
		await click(byTest("delete-account-cancel")!);
		assert.equal(byTest("delete-account-dialog"), null);
	});
});

describe("phone-width sidebar drawer", () => {
	function Probe() {
		const { open, drawer, toggle } = useSidebar();
		return <button type="button" data-testid="probe" data-open={String(open)} data-drawer={String(!!drawer)} onClick={toggle} />;
	}
	const probe = () => byTest("probe")!;

	it("desktop (no hosted provider): never a drawer, even at phone width", async () => {
		storage.clear();
		Object.assign(dom.window, { innerWidth: 390 });
		await mount(<SidebarProvider><Probe /></SidebarProvider>);
		assert.equal(probe().dataset.drawer, "false");
		assert.equal(probe().dataset.open, "true", "the desktop default (open) is unchanged");
	});

	it("hosted at phone width: a closed drawer that toggles without touching the saved preference", async () => {
		storage.clear();
		Object.assign(dom.window, { innerWidth: DRAWER_BELOW - 1 });
		await mount(<HostedProvider hosted><HostedAppFacts hosted><SidebarProvider><Probe /></SidebarProvider></HostedAppFacts></HostedProvider>);
		assert.equal(probe().dataset.drawer, "true");
		assert.equal(probe().dataset.open, "false");
		await click(probe());
		assert.equal(probe().dataset.open, "true");
		assert.equal(storage.get("lh:sidebar-open"), undefined);
	});

	it("hosted at desktop width: the ordinary inline sidebar", async () => {
		storage.clear();
		Object.assign(dom.window, { innerWidth: 1280 });
		await mount(<HostedProvider hosted><HostedAppFacts hosted><SidebarProvider><Probe /></SidebarProvider></HostedAppFacts></HostedProvider>);
		assert.equal(probe().dataset.drawer, "false");
		assert.equal(probe().dataset.open, "true");
	});
});
