/** Delete in the real sidebar: the learner confirms the contents of now, also directly after a turn of their own. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { ServerEventType } from "@orbitutor/core";
import { AppShell, SidebarProvider } from "../src/components/sidebar.tsx";
import { ServerEventsProvider, type NotifySource } from "../src/components/server-events.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const originalError = console.error;
const STALE = "The folder changed. Nothing was deleted.";
const now = "2026-12-20T10:00:00.000Z";
interface Lesson { id: string; title: string; versionKey: string; folderId: string | null }

let lessons: Lesson[];
/** The reads and the deletes, in their order. */
let requests: string[];
/** What a read of the folders gives instead of its answer. */
let failure: (() => Response) | undefined;
let close: (() => Promise<void>) | undefined;
beforeEach(() => {
	console.error = () => {}; // the other reads of the frame have no answer here
	lessons = [{ id: "c", title: "Tides", versionKey: "one", folderId: "f" }];
	requests = [];
	failure = undefined;
});
afterEach(async () => {
	await close?.();
	close = undefined;
	console.error = originalError;
});

const sources = () => ({
	organization: { version: 1, folders: [{ id: "f", name: "Physics", parentId: null, createdAt: now }], placements: Object.fromEntries(lessons.map(({ id, folderId }) => [id, { folderId }])) },
	sources: lessons.map(({ id, title, versionKey }) => ({ id, kind: "chat", label: title, createdAt: now, versionKey })),
});
/** The rules of the server: a delete names the versions that the learner saw. */
async function answer(url: string, init?: RequestInit): Promise<Response> {
	if (init?.method !== "DELETE") {
		if (url === "/api/chats") {
			requests.push("read lessons");
			return Response.json({ chats: lessons.map(({ folderId: _folder, ...lesson }) => ({ ...lesson, kind: "teach", createdAt: now, updatedAt: now, messageCount: 2, phase: "teach" })) });
		}
		if (url === "/api/graph/sources") return failure?.() ?? Response.json(sources());
		throw new Error("no answer");
	}
	const at = new URL(url, "http://x");
	requests.push(`delete ${at.pathname}`);
	if (at.pathname.startsWith("/api/chats/")) {
		const lesson = lessons.find(({ id }) => at.pathname.endsWith(`/${id}`));
		if (lesson?.versionKey !== at.searchParams.get("version")) return Response.json({ error: "Another program changed this lesson.", code: "lesson_busy" }, { status: 409 });
		lessons = lessons.filter((one) => one !== lesson);
		return Response.json({ graphRevision: 1 });
	}
	const scope = JSON.parse(String(init.body)) as { chatIds: string[]; versionKeys?: Record<string, string> };
	const inside = lessons.filter(({ folderId }) => folderId === "f");
	const isSame = scope.chatIds.length === inside.length && inside.every(({ id, versionKey }) => scope.versionKeys?.[id] === versionKey);
	if (!isSame) return Response.json({ error: STALE, code: "folder_scope_changed" }, { status: 409 });
	lessons = lessons.filter(({ folderId }) => folderId !== "f");
	return Response.json({ deletedChatIds: inside.map(({ id }) => id), graphRevision: 1 });
}

async function mount() {
	const browser = {
		localStorage: { getItem: (key: string) => (key === "lh:sidebar-open" ? "1" : null), setItem() {}, removeItem() {} },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	};
	const saved = Object.keys(browser).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	for (const [key, value] of Object.entries(browser)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const events = new Map<string, (data: string) => void>();
	const connect = (): NotifySource => ({ onOpen() {}, close() {}, onEvent: (name, cb) => void events.set(name, cb) });
	const f = await mountPluginChrome({ activate() {} }, <ServerEventsProvider connect={connect}><SidebarProvider><AppShell><p>x</p></AppShell></SidebarProvider></ServerEventsProvider>, { pathname: "/", fetch: ((url: string, init?: RequestInit) => answer(String(url), init)) as typeof fetch });
	close = async () => {
		await f.close();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	const settle = (ms = 0) => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, i === 0 ? ms : 0)); });
	await settle();
	const find = (id: string) => f.document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
	const press = async (id: string) => { await f.click(find(id)!); await settle(); };
	const menu = async (selector: string) => act(async () => { f.document.querySelector(selector)!.dispatchEvent(new window.Event("contextmenu", { bubbles: true, cancelable: true })); });
	return {
		find, press, settle,
		text: () => f.document.querySelector("aside")!.textContent!,
		send: (name: ServerEventType, data: object) => act(async () => events.get(name)!(JSON.stringify(data))),
		openFolderDelete: async () => { await menu('[data-testid="sidebar-folder-f"]'); await press("folder-ctx-delete"); },
		openLessonDelete: async () => { await menu('[data-session-id="c"]'); await press("ctx-delete"); },
	};
}

describe("the delete of a folder", () => {
	it("works the first time after a turn in one of its lessons", async () => {
		const f = await mount();
		lessons[0]!.versionKey = "two";
		await f.send("turn-settled", { chatId: "c" });
		await f.openFolderDelete();
		await f.press("delete-confirm");
		assert.deepEqual([lessons, f.find("delete-folder-dialog"), f.text().includes(STALE)], [[], null, false]);
	});
	it("shows the contents of now, and a change after that still needs a new look", async () => {
		const f = await mount();
		lessons.push({ id: "d", title: "Waves", versionKey: "one", folderId: "f" });
		await f.openFolderDelete();
		assert.match(f.find("delete-folder-dialog")!.textContent!, /the 2 sessions inside/);
		lessons[1]!.versionKey = "two";
		await f.press("delete-confirm");
		assert.deepEqual([lessons.length, f.find("delete-folder-dialog"), f.text().includes(STALE)], [2, null, true]);
		await f.openFolderDelete();
		await f.press("delete-confirm");
		assert.deepEqual(lessons, []);
	});
	it("asks first when a lesson came into the empty folder", async () => {
		lessons[0]!.folderId = null;
		const f = await mount();
		lessons[0]!.folderId = "f";
		await f.openFolderDelete();
		assert.deepEqual([lessons.length, requests.filter((request) => request.startsWith("delete")), f.find("delete-folder-dialog") !== null], [1, [], true]);
	});
	it("with no answer about the contents deletes nothing and says so", async () => {
		const f = await mount();
		for (const [broken, message] of [
			[() => { throw new TypeError("fetch failed"); }, "Could not delete the folder — network error."],
			[() => Response.json({ error: "secret detail" }, { status: 500 }), "Could not delete the folder (500)."],
			[() => Response.json({ organization: { version: 1, folders: [], placements: {} }, sources: [] }), "This folder changed. Nothing was deleted."],
		] as const) {
			failure = broken;
			await f.openFolderDelete();
			assert.ok(f.text().includes(message), f.text());
			assert.deepEqual([f.find("delete-folder-dialog"), lessons.length, f.text().includes("secret")], [null, 1, false]);
		}
	});
});

describe("the delete of a lesson", () => {
	beforeEach(() => { lessons[0]!.folderId = null; });
	it("works the first time after the learner closed a question", async () => {
		const f = await mount();
		lessons[0]!.versionKey = "two";
		await f.send("record-changed", { chatId: "c" });
		await f.settle(300);
		await f.openLessonDelete();
		await f.press("delete-confirm");
		assert.deepEqual([lessons, f.find("delete-session-dialog")], [[], null]);
	});
	it("reads the list again after it, because another version can have this id now", async () => {
		const f = await mount();
		await f.openLessonDelete();
		await f.press("delete-confirm");
		assert.equal(requests.at(-1), "read lessons");
		assert.ok(requests.lastIndexOf("delete /api/chats/c") > 0);
	});
});
