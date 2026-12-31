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
const NO_DELETE_ANSWER = "OrbiTutor got no answer to the delete. Look in the list to see if the folder is still there.";
const now = "2026-12-20T10:00:00.000Z";
interface Lesson { id: string; title: string; versionKey: string; folderId: string | null }
interface Folder { id: string; name: string; parentId: string | null }

let lessons: Lesson[];
let folders: Folder[];
/** The imported notes in the folder "f". */
let notes: string[];
/** The answers to these requests wait for this promise. */
let waits: { on: string; until: Promise<unknown> } | undefined;
/** The reads and the deletes, in their order. */
let requests: string[];
/** What a read of the folders gives instead of its answer. */
let failure: (() => Response) | undefined;
let close: (() => Promise<void>) | undefined;
beforeEach(() => {
	console.error = () => {}; // the other reads of the frame have no answer here
	lessons = [{ id: "c", title: "Tides", versionKey: "one", folderId: "f" }];
	folders = [{ id: "f", name: "Physics", parentId: null }];
	notes = [];
	requests = [];
	failure = undefined;
	waits = undefined;
});
afterEach(async () => {
	await close?.();
	close = undefined;
	console.error = originalError;
});

const sources = () => ({
	organization: { version: 1, folders: folders.map((folder) => ({ ...folder, createdAt: now })), placements: Object.fromEntries([...lessons.map(({ id, folderId }) => [id, { folderId }]), ...notes.map((id) => [id, { folderId: "f" }])]) },
	sources: [...lessons.map(({ id, title, versionKey }) => ({ id, kind: "chat", label: title, createdAt: now, versionKey })), ...notes.map((id) => ({ id, kind: "notes", label: id, createdAt: now }))],
});
const deletes = () => requests.filter((request) => request.startsWith("delete"));
/** The rules of the server: a delete names the versions that the learner saw. */
async function answer(url: string, init?: RequestInit): Promise<Response> {
	if (waits && `${init?.method ?? "GET"} ${url.split("?")[0]}` === waits.on) {
		const stopped = new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError"))));
		const { until } = waits;
		const reply = await answerNow(url, init);
		await Promise.race([until, stopped]);
		return reply;
	}
	return answerNow(url, init);
}
async function answerNow(url: string, init?: RequestInit): Promise<Response> {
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
	if (!folders.some(({ id }) => at.pathname.endsWith(`/${id}`))) return Response.json({ error: "This folder changed. Nothing was deleted.", code: "not_found" }, { status: 404 });
	const inside = lessons.filter(({ folderId }) => folderId === "f");
	const isSame = scope.chatIds.length === inside.length && inside.every(({ id, versionKey }) => scope.versionKeys?.[id] === versionKey);
	if (!isSame) return Response.json({ error: STALE, code: "folder_scope_changed" }, { status: 409 });
	lessons = lessons.filter(({ folderId }) => folderId !== "f");
	folders = folders.filter(({ id, parentId }) => !at.pathname.endsWith(`/${id}`) && parentId !== "f");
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
		openFolderDelete: async (id = "f") => { await menu(`[data-testid="sidebar-folder-${id}"]`); await press("folder-ctx-delete"); },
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
	for (const [what, add] of [
		["a subfolder", () => folders.push({ id: "g", name: "Waves", parentId: "f" })],
		["a note", () => notes.push("n")],
	] as const) it(`asks first when ${what} came into the empty folder`, async () => {
		lessons = [];
		const f = await mount();
		add();
		await f.openFolderDelete();
		assert.deepEqual([deletes(), f.find("delete-folder-dialog") !== null], [[], true]);
	});
	it("an empty folder with a subfolder that the learner sees goes at once", async () => {
		lessons = [];
		folders.push({ id: "g", name: "Waves", parentId: "f" });
		const f = await mount();
		await f.openFolderDelete();
		assert.deepEqual([folders, f.find("delete-folder-dialog")], [[], null]);
	});
	it("a second Delete on the same empty folder does nothing, also before the list is new", async () => {
		lessons = [];
		const f = await mount();
		let end!: (value: unknown) => void;
		waits = { on: "DELETE /api/graph/sources/folders/f", until: new Promise((resolve) => { end = resolve; }) };
		await f.openFolderDelete();
		await f.openFolderDelete();
		assert.equal(f.find("sidebar-folder-f")!.getAttribute("aria-busy"), "true");
		let list!: (value: unknown) => void;
		waits = { on: "GET /api/graph/sources", until: new Promise((resolve) => { list = resolve; }) };
		end(undefined);
		await f.settle();
		await f.openFolderDelete();
		assert.deepEqual([deletes().length, f.find("sidebar-folder-error"), f.find("delete-folder-dialog")], [1, null, null]);
		list(undefined);
		await f.settle();
		assert.equal(f.find("sidebar-folder-f"), null);
		folders = [{ id: "f", name: "Physics", parentId: null }];
		await f.send("sources-changed", {});
		await f.settle();
		assert.equal(f.find("sidebar-folder-f")!.getAttribute("aria-busy"), null, "a sync can bring the folder back");
	});
	it("an empty folder that a sync brings back before the list is new can go again", async () => {
		lessons = [];
		const f = await mount();
		let end!: (value: unknown) => void;
		waits = { on: "DELETE /api/graph/sources/folders/f", until: new Promise((resolve) => { end = resolve; }) };
		await f.openFolderDelete();
		folders = [{ id: "f", name: "Physics", parentId: null }];
		await f.send("sources-changed", {});
		await f.settle();
		assert.equal(f.find("sidebar-folder-f")!.getAttribute("aria-busy"), "true", "the delete has no answer yet");
		waits = undefined;
		end(undefined);
		await f.settle();
		assert.equal(f.find("sidebar-folder-f")!.getAttribute("aria-busy"), null);
		await f.openFolderDelete();
		assert.deepEqual([deletes().length, folders, f.find("sidebar-folder-error")], [2, [], null]);
	});
	it("a delete whose connection breaks says that it has no answer, and shows the folders of now", async () => {
		lessons = [];
		const f = await mount();
		const until = Promise.reject(new TypeError("fetch failed"));
		until.catch(() => {});
		waits = { on: "DELETE /api/graph/sources/folders/f", until };
		await f.openFolderDelete();
		assert.deepEqual([f.find("sidebar-folder-error")!.textContent!.includes(NO_DELETE_ANSWER), f.text().includes("network error")], [true, false]);
		assert.equal(f.find("sidebar-folder-f"), null, "the server deleted it before the connection broke");
	});
	it("a delete with no answer stops after a time, says so, and shows the folders of now", async () => {
		const f = await mount();
		const { setTimeout: later } = globalThis;
		globalThis.setTimeout = ((work: () => void, ms?: number) => later(work, ms === 10_000 ? 60 : ms)) as typeof setTimeout;
		try {
			for (const isGone of [false, true]) {
				lessons = [];
				folders = [{ id: "f", name: "Physics", parentId: null }];
				await f.send("sources-changed", {});
				await f.settle();
				requests = [];
				waits = { on: "DELETE /api/graph/sources/folders/f", until: new Promise(() => {}) };
				await f.openFolderDelete();
				assert.equal(f.find("sidebar-folder-f")!.getAttribute("aria-busy"), "true");
				if (!isGone) folders = [{ id: "f", name: "Biology", parentId: null }];
				await f.settle(100);
				const row = f.find("sidebar-folder-f");
				assert.deepEqual([row?.getAttribute("aria-busy") ?? null, row?.textContent?.includes("Biology") ?? null], isGone ? [null, null] : [null, true]);
				assert.deepEqual([f.find("sidebar-folder-error")!.textContent!.includes(NO_DELETE_ANSWER), f.text().includes("network error"), deletes().length], [true, false, 1]);
				if (isGone) continue;
				waits = undefined;
				await f.openFolderDelete();
				assert.deepEqual([deletes().length, folders], [2, []], "the learner can try again");
			}
		} finally { globalThis.setTimeout = later; }
	});
	it("after an error, the learner can delete the empty folder again", async () => {
		lessons = [];
		const f = await mount();
		const before = folders;
		folders = [];
		failure = () => Response.json({ ...sources(), organization: { version: 1, folders: before.map((folder) => ({ ...folder, createdAt: now })), placements: {} } });
		await f.openFolderDelete();
		assert.notEqual(f.find("sidebar-folder-error"), null);
		assert.equal(f.find("sidebar-folder-f")!.getAttribute("aria-busy"), null);
		folders = before;
		await f.openFolderDelete();
		assert.deepEqual([folders, deletes().length], [[], 2]);
	});
	it("shows on the row that it reads the contents, and stops after a time with no answer", async () => {
		const f = await mount();
		const { setTimeout: later } = globalThis;
		globalThis.setTimeout = ((work: () => void, ms?: number) => later(work, ms === 10_000 ? 60 : ms)) as typeof setTimeout;
		try {
			waits = { on: "GET /api/graph/sources", until: new Promise(() => {}) };
			let reads = 0;
			failure = () => { reads++; return Response.json(sources()); };
			await f.openFolderDelete();
			await f.openFolderDelete();
			assert.equal(reads, 1, "a second Delete on the same folder starts no new read");
			const row = f.find("sidebar-folder-f")!;
			assert.deepEqual([row.getAttribute("aria-busy"), row.className.includes("animate-pulse")], ["true", true]);
			await f.settle(100);
			assert.deepEqual([row.getAttribute("aria-busy"), f.find("delete-folder-dialog"), lessons.length], [null, null, 1]);
			assert.ok(f.text().includes("Could not delete the folder — network error."));
		} finally { globalThis.setTimeout = later; }
		waits = undefined;
		await f.openFolderDelete();
		assert.notEqual(f.find("delete-folder-dialog"), null);
	});
	it("the last click wins, and the late answer for the first folder shows nothing", async () => {
		for (const first of [() => Response.json(sources()), () => Response.json({}, { status: 500 })]) {
			folders = [{ id: "f", name: "Physics", parentId: null }, { id: "h", name: "History", parentId: null }];
			lessons = [{ id: "c", title: "Tides", versionKey: "one", folderId: "f" }, { id: "d", title: "Rome", versionKey: "one", folderId: "h" }];
			const f = await mount();
			let end!: (value: unknown) => void;
			waits = { on: "GET /api/graph/sources", until: new Promise((resolve) => { end = resolve; }) };
			failure = first;
			await f.openFolderDelete("f");
			waits = failure = undefined;
			await f.openFolderDelete("h");
			end(undefined);
			await f.settle();
			assert.match(f.find("delete-folder-dialog")!.textContent!, /History/);
			assert.deepEqual([f.find("sidebar-folder-error"), f.find("sidebar-folder-f")!.getAttribute("aria-busy")], [null, null]);
			await close?.();
			close = undefined;
		}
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
	it("an event during a read of the list gives one more read at the end", async () => {
		const f = await mount();
		let end!: (value: unknown) => void;
		waits = { on: "GET /api/chats", until: new Promise((resolve) => { end = resolve; }) };
		await f.send("turn-started", { chatId: "c" });
		await f.settle(300);
		const reads = requests.length;
		lessons[0]!.versionKey = "two";
		for (let i = 0; i < 3; i++) { await f.send("turn-settled", { chatId: "c" }); await f.settle(300); }
		assert.equal(requests.length, reads, "one read at a time");
		waits = undefined;
		end(undefined);
		await f.settle();
		assert.equal(requests.length, reads + 1);
		await f.openLessonDelete();
		await f.press("delete-confirm");
		assert.deepEqual(lessons, []);
	});
	it("reads the list again after it, because another version can have this id now", async () => {
		const f = await mount();
		await f.openLessonDelete();
		await f.press("delete-confirm");
		assert.equal(requests.at(-1), "read lessons");
		assert.ok(requests.lastIndexOf("delete /api/chats/c") > 0);
	});
});
