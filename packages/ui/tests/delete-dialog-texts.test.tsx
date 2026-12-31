/** What the delete dialogs say: with a Trash (the desktop) and with none (the web app). And what they send. */
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { SourceEntry } from "@orbitutor/core";
import { ALL_CAPABILITIES_ON, CapabilitiesProvider } from "../src/components/capabilities.tsx";
import { DeleteFolderDialog, DeleteSessionBody, DeleteSessionDialog, folderDeleteCopy } from "../src/components/delete-session-dialog.tsx";
import { DeleteSourceBody, requestSourceDeletion } from "../src/components/delete-source-dialog.tsx";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";
import { installModalDom } from "./helpers/modal-dom.ts";

const nothing = () => {};
const textOf = (element: React.ReactElement, trash: "on" | "off"): string =>
	parseHTML(`<main>${renderToStaticMarkup(<CapabilitiesProvider capabilities={{ ...ALL_CAPABILITIES_ON, trash }}>{element}</CapabilitiesProvider>)}</main>`).document.querySelector("main")!.textContent!;
const session = <DeleteSessionBody chat={{ id: "c", title: "Tides" }} traces={false} busy={false} failure={null} onTraces={nothing} onClose={nothing} onRun={nothing} />;
const copy = folderDeleteCopy({ sessions: 3, subfolders: 1, notes: 2, parentName: null });
const folder = <DeleteSessionBody chat={{ id: "f", title: "Physics" }} copy={copy} traces={false} busy={false} failure={null} onTraces={nothing} onClose={nothing} onRun={nothing} />;
const sources = <DeleteSourceBody sources={[{ id: "c", kind: "chat", label: "Tides" } as SourceEntry]} folders={[]} deleteSessions={false} onDeleteSessions={nothing} busy={false} failure="" onClose={nothing} onRun={nothing} />;

describe("the texts of the delete dialogs", () => {
	const cases: [string, React.ReactElement, string, string][] = [
		["a session", session,
			"This removes the session from your lists. OrbiTutor keeps it on this computer for 30 days of use, and then erases it. You cannot restore it in this version. Everything it added to the graph stays unless you check below.",
			"This permanently removes the session — its messages, background jobs, and extraction records. Everything it added to the graph stays unless you check below. This cannot be undone."],
		["a folder", folder,
			"This removes the folder and the 3 sessions and 1 subfolder inside from your lists. OrbiTutor keeps the sessions on this computer for 30 days of use, and then erases them. You cannot restore them in this version. Everything they added to the graph stays unless you check below. 2 imported notes files inside move to the top level.",
			"This permanently removes the folder and the 3 sessions and 1 subfolder inside — the sessions’ messages, background jobs, and extraction records. Everything they added to the graph stays unless you check below. 2 imported notes files inside move to the top level. This cannot be undone."],
		["the sources", sources,
			"Checking this also removes these sessions from your lists. OrbiTutor keeps them on this computer for 30 days of use, and then erases them. You cannot restore them in this version.",
			"Checking this also permanently deletes their messages and background jobs."],
	];
	for (const [name, element, withTrash, final] of cases) it(`${name}: the desktop names the Trash, and the web app keeps its text`, () => {
		const [desktop, web] = [textOf(element, "on"), textOf(element, "off")];
		assert.ok(desktop.includes(withTrash), desktop);
		assert.doesNotMatch(desktop, /permanently|cannot be undone/);
		assert.ok(web.includes(final), web);
		assert.doesNotMatch(web, /30 days|restore/);
	});
});

describe("the dialog of a folder with no sessions", () => {
	const TOP = "inside moves to the top level.";
	for (const [name, contents, inside, notes] of [
		["one subfolder", { subfolders: 1, notes: 0 }, " and the 1 subfolder inside", ""],
		["two subfolders", { subfolders: 2, notes: 0 }, " and the 2 subfolders inside", ""],
		["one note", { subfolders: 0, notes: 1 }, "", ` 1 imported notes file ${TOP}`],
		["a subfolder with a note", { subfolders: 1, notes: 1 }, " and the 1 subfolder inside", ` 1 imported notes file ${TOP}`],
	] as const) it(`${name}: says nothing about sessions`, () => {
		const words = folderDeleteCopy({ sessions: 0, ...contents, parentName: null });
		const dialog = <DeleteSessionBody chat={{ id: "f", title: "Physics" }} copy={words} traces={false} busy={false} failure={null} onTraces={nothing} onClose={nothing} onRun={nothing} />;
		assert.equal(textOf(dialog, "on"), `Delete folder?PhysicsThis removes the folder${inside}.${notes} This cannot be undone.CancelDelete`);
		assert.equal(textOf(dialog, "off"), `Delete folder?PhysicsThis permanently removes the folder${inside}.${notes} This cannot be undone.CancelDelete`);
	});
	it("with a session, the words about sessions stay", () => {
		const words = folderDeleteCopy({ sessions: 1, subfolders: 0, notes: 0, parentName: null });
		assert.match(words.trashBody, /the 1 session inside from your lists\. OrbiTutor keeps the sessions/);
		assert.notEqual(words.traces, null);
	});
});

describe("the requests of the delete dialogs", () => {
	let root: Root | undefined;
	let restore: () => void = nothing;
	const originalFetch = globalThis.fetch;
	/** The dialog gives the focus back in a timer, and it needs the document. */
	const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
	afterEach(async () => {
		await act(async () => root?.unmount());
		await settled();
		restore();
		globalThis.fetch = originalFetch;
	});
	async function open(element: React.ReactElement, answer: () => Response | Promise<Response>) {
		const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
		const globals = { React, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
		const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		Object.assign(globalThis, globals);
		const restoreModal = installModalDom(dom);
		restore = () => {
			restoreModal();
			for (const [key, value] of saved) if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key);
		};
		const requests: unknown[] = [];
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			requests.push([url, init?.method, init?.body ?? null]);
			return answer();
		}) as typeof fetch;
		root = createRoot(document.querySelector("#root")!);
		await act(async () => root!.render(<InteractionLayersProvider>{element}</InteractionLayersProvider>));
		const press = (id: string) => act(async () => document.querySelector<HTMLElement>(`[data-testid='${id}']`)!.click());
		return { requests, press, failure: () => document.querySelector("[data-testid='delete-failure'] span")?.textContent ?? null };
	}
	const scope = { parentId: null, folderIds: ["f"], chatIds: ["c"], noteIds: [] };
	it("a session: the mode, the answer, and a second try after an error", async () => {
		const done: unknown[] = [];
		const answers = [Response.json({ error: "A turn is running", code: "turn_in_flight" }, { status: 409 }), Response.json({ graphRevision: 7 })];
		const f = await open(<DeleteSessionDialog chat={{ id: "c", title: "Tides" }} onClose={nothing} onDeleted={(...all) => void done.push(all)} />, () => answers.shift()!);
		await f.press("delete-confirm");
		assert.deepEqual([f.failure(), done], ["A turn is running", []]);
		await f.press("delete-retry");
		assert.deepEqual([f.requests, done], [Array(2).fill(["/api/chats/c?mode=preserve-graph", "DELETE", null]), [["c", "preserve-graph", 7]]]);
	});
	it("a session sends the version that the dialog shows; after \"busy\" it shows the lesson of now, and the next press is for that one", async () => {
		const done: unknown[] = [];
		const BUSY = "Another program changed this lesson at the same time. Try again.";
		const answers = [Response.json({ error: BUSY, code: "lesson_busy" }, { status: 409 }), Response.json({ chats: [{ id: "c", title: "Tides (phone)", versionKey: "two" }] }), Response.json({ graphRevision: 7 })];
		const f = await open(<DeleteSessionDialog chat={{ id: "c", title: "Tides", versionKey: "one" }} onClose={nothing} onDeleted={(...all) => void done.push(all)} />, () => answers.shift()!);
		await f.press("delete-confirm");
		assert.deepEqual([f.failure(), document.querySelector("[data-testid='session-name-code']")!.textContent, done], [BUSY, "Tides (phone)", []]);
		await f.press("delete-retry");
		assert.deepEqual([f.requests, done], [[["/api/chats/c?mode=preserve-graph&version=one", "DELETE", null], ["/api/chats", undefined, null], ["/api/chats/c?mode=preserve-graph&version=two", "DELETE", null]], [["c", "preserve-graph", 7]]]);
	});
	it("the sources send their versions, and after \"busy\" the dialog gets the sources of now", async () => {
		const sent: unknown[] = [], fresh: unknown[] = [];
		const answers = [Response.json({ error: "Busy", code: "lesson_busy" }, { status: 409 }), Response.json({ sources: [{ id: "c", kind: "chat", versionKey: "two" }, { id: "other", kind: "chat" }] })];
		globalThis.fetch = (async (url: string, init?: RequestInit) => { sent.push([url, init?.body ?? null]); return answers.shift()!; }) as typeof fetch;
		await assert.rejects(requestSourceDeletion({ sources: [{ id: "c", kind: "chat", label: "x", createdAt: null, versionKey: "one" }], folders: [] }, true, (now) => void fresh.push(now)), /Busy/);
		assert.deepEqual([sent, fresh], [[["/api/graph/sources", JSON.stringify({ sourceIds: ["c"], folderIds: [], deleteSessions: true, versionKeys: { c: "one" } })], ["/api/graph/sources", null]], [[{ id: "c", kind: "chat", versionKey: "two" }]]]);
	});
	it("a folder: it sends the reviewed scope, and gives the deleted sessions", async () => {
		const done: unknown[] = [];
		const f = await open(<DeleteFolderDialog folder={{ id: "f 1", name: "Physics", copy, scope }} onClose={nothing} onStale={(message) => assert.fail(message)} onDeleted={(result) => void done.push(result)} />, () => Response.json({ deletedChatIds: ["c"], graphRevision: 3 }));
		await f.press("delete-confirm");
		assert.deepEqual([f.requests, done], [[["/api/graph/sources/folders/f%201?mode=preserve-graph", "DELETE", JSON.stringify(scope)]], [{ deletedChatIds: ["c"], graphRevision: 3 }]]);
	});
	it("a folder that changed closes with its message, and a session that is gone shows its message", async () => {
		const stale: string[] = [];
		const gone = () => Response.json({ error: "Gone", code: "not_found" }, { status: 404 });
		const f = await open(<DeleteFolderDialog folder={{ id: "f", name: "Physics", copy, scope }} onClose={nothing} onStale={(message) => void stale.push(message)} onDeleted={() => assert.fail()} />, gone);
		await f.press("delete-confirm");
		assert.deepEqual(stale, ["Gone"]);
		await act(async () => root!.unmount());
		await settled();
		restore();
		const s = await open(<DeleteSessionDialog chat={{ id: "c", title: "Tides" }} onClose={nothing} onDeleted={() => assert.fail()} />, gone);
		await s.press("delete-confirm");
		assert.equal(s.failure(), "Gone");
	});
	it("no network: a clear message", async () => {
		const f = await open(<DeleteSessionDialog chat={{ id: "c", title: "Tides" }} onClose={nothing} onDeleted={() => assert.fail()} />, () => { throw new TypeError("fetch failed"); });
		await f.press("delete-confirm");
		assert.equal(f.failure(), "Delete failed — network error. Try again.");
	});
});
