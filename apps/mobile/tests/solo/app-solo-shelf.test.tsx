/**
 * The home list and the Practice tab with lessons only on this phone (ADR 0005,
 * slice S8): the screens of a paired computer, on the phone's own store.
 */
import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import path from "node:path";
import { Alert } from "react-native";

import { DELETE_BODY, TRACES_BODY, TRACES_TITLE } from "@/components/delete-session-sheet";
import { clearLastKnownDue } from "@/lib/practice-due";
import { FakeMac, pairedConnection } from "../helpers/fake-mac";
import { makeTestStore } from "../helpers/local-store";
import { call, scriptedEngine } from "../helpers/scripted-engine";
import { taught, TREE } from "../helpers/solo-app";
import { familyOf, users } from "../helpers/sync-records";
import { inTab } from "../helpers/tabs";

const mockKeychain = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
	AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
	WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
	getItemAsync: async (key: string) => mockKeychain.get(key) ?? null,
	setItemAsync: async (key: string, value: string) => void mockKeychain.set(key, value),
	deleteItemAsync: async (key: string) => void mockKeychain.delete(key),
}));
jest.mock("expo-device", () => ({ deviceName: "Test iPhone" }));
jest.mock("expo-camera", () => ({
	CameraView: () => null,
	useCameraPermissions: () => [{ granted: false }, async () => ({ granted: false })],
}));
jest.mock("@/lib/native-pinned-fetch", () => ({
	nativePinnedFetch: () => (url: string, init: RequestInit) =>
		(globalThis.fetch as typeof fetch)(url, init),
}));
// The menus run the chosen item in `onDismiss`, which has no native side in Jest.
jest.mock("react-native/Libraries/Modal/Modal", () => {
	const React = jest.requireActual<typeof import("react")>("react");
	function MockModal(props: { visible?: boolean; onDismiss?: () => void; children?: unknown }) {
		const was = React.useRef(props.visible);
		React.useEffect(() => {
			if (was.current && !props.visible) props.onDismiss?.();
			was.current = props.visible;
		});
		return props.visible === false ? null : (props.children as React.ReactNode);
	}
	return { __esModule: true, default: MockModal };
});
const mockPhone = {
	store: null as ReturnType<typeof makeTestStore> | null,
	engine: null as ReturnType<typeof scriptedEngine>["engine"] | null,
};
// The lessons keep one store for each app run, so each test gives it a new database.
jest.mock("@/store/local-store", () => ({
	...jest.requireActual("@/store/local-store"),
	openPhoneStore: () => mockPhone.store,
}));
jest.mock("@/lib/chatgpt-native", () => ({
	chatGPTPhone: () => ({
		auth: { account: async () => null, accessToken: async () => "token" },
		fetch: async () => ({
			ok: true,
			json: async () => ({ models: [{ slug: "gpt-5.5", visibility: "list" }] }),
		}),
	}),
}));
jest.mock("lh-solo-engine", () => ({
	...jest.requireActual("lh-solo-engine"),
	chatGPTEngine: () => mockPhone.engine,
}));

const APP = path.resolve(__dirname, "../../src/app");
jest.setTimeout(20_000);
mockPhone.store = makeTestStore();
const store = mockPhone.store;

beforeEach(() => {
	clearLastKnownDue();
	mockKeychain.clear();
	mockKeychain.set(
		"lh.flags.v1",
		JSON.stringify({ v: 1, overrides: { macRemote: false, onPhone: true } }),
	);
});
afterEach(() => {
	jest.restoreAllMocks();
	for (const { id } of store.chats.listChats()) store.chats.deleteChat(id);
	store.db.run("DELETE FROM practice_events");
	store.sync.organization.save({ folders: [], placements: [] });
});

function lesson(title: string): string {
	const { id } = store.chats.createChat(title);
	store.chats.saveMessages(id, users(`${title}-a`));
	return id;
}
async function openMenu(id: string) {
	await renderRouter(APP, { initialUrl: "/" });
	const teach = await inTab("teach");
	await act(async () => fireEvent(await teach.findByTestId(`session-${id}`), "longPress"));
	expect(await screen.findByTestId("session-menu")).toBeTruthy();
	return teach;
}
const answerPrompt = (text: string) =>
	jest.spyOn(Alert, "prompt").mockImplementationOnce((_title, _message, buttons) => {
		const list = buttons as { text: string; onPress?: (v?: string) => void }[];
		list.find((b) => b.text === "Save")!.onPress!(text);
	});

it("deletes a lesson from its menu, with the text of the owner and no check at the start", async () => {
	const id = lesson("Tides");
	const teach = await openMenu(id);
	await fireEvent.press(screen.getByTestId("menu-delete"));
	expect(await screen.findByTestId("delete-session-name")).toHaveTextContent("Tides");
	expect(screen.getByText("Delete session?")).toBeTruthy();
	expect(screen.getByText(DELETE_BODY)).toBeTruthy();
	const box = screen.getByLabelText(`${TRACES_TITLE}. ${TRACES_BODY}`);
	expect(box.props.accessibilityState).toMatchObject({ checked: false });
	await fireEvent.press(screen.getByTestId("delete-session-confirm"));
	await waitFor(() => expect(teach.queryByTestId(`session-${id}`)).toBeNull());
	expect(screen.queryByTestId("delete-session-sheet")).toBeNull();
	expect(familyOf(store, id).deletes[0]!.mode).toBe("preserve-graph");
});

it("the check also removes the ideas, and Cancel deletes nothing", async () => {
	const id = lesson("Tides");
	await openMenu(id);
	await fireEvent.press(screen.getByTestId("menu-delete"));
	await fireEvent.press(await screen.findByTestId("delete-traces"));
	await fireEvent.press(screen.getByTestId("delete-session-cancel"));
	expect(screen.queryByTestId("delete-session-sheet")).toBeNull();
	expect(store.chats.getChat(id)).not.toBeNull();
	const teach = await inTab("teach");
	await act(async () => fireEvent(teach.getByTestId(`session-${id}`), "longPress"));
	await fireEvent.press(await screen.findByTestId("menu-delete"));
	// The sheet forgot the check of the last time.
	const box = await screen.findByTestId("delete-traces");
	expect(box.props.accessibilityState).toMatchObject({ checked: false });
	await fireEvent.press(box);
	await fireEvent.press(screen.getByTestId("delete-session-confirm"));
	await waitFor(() => expect(store.chats.getChat(id)).toBeNull());
	expect(familyOf(store, id).deletes[0]!.mode).toBe("delete-nodes");
});

it("a refused delete says why, and the lesson stays", async () => {
	const id = lesson("Tides");
	const job = store.jobs.createJob({
		chatId: id,
		kind: "research",
		toolCallId: "call_1",
		input: {},
	} as never);
	const teach = await openMenu(id);
	store.jobs.updateJob(job.id, { status: "running" } as never);
	await fireEvent.press(screen.getByTestId("menu-delete"));
	await fireEvent.press(await screen.findByTestId("delete-session-confirm"));
	expect(await screen.findByTestId("delete-session-error")).toHaveTextContent(
		/^An assistant still works for this session\./,
	);
	expect(teach.getByTestId(`session-${id}`)).toBeTruthy();
	store.jobs.updateJob(job.id, { status: "done" } as never);
	expect(screen.getByText("Try again")).toBeTruthy();
	await fireEvent.press(screen.getByTestId("delete-session-confirm"));
	await waitFor(() => expect(teach.queryByTestId(`session-${id}`)).toBeNull());
});

it("renames a lesson and moves it to a new folder", async () => {
	const id = lesson("Tides");
	const teach = await openMenu(id);
	answerPrompt("The tides");
	await fireEvent.press(screen.getByTestId("menu-rename"));
	await waitFor(() => expect(teach.getByTestId(`session-${id}`)).toHaveTextContent(/The tides/));
	await act(async () => fireEvent(teach.getByTestId(`session-${id}`), "longPress"));
	await fireEvent.press(await screen.findByTestId("menu-move"));
	answerPrompt("Sea");
	await fireEvent.press(await screen.findByTestId("move-new-folder"));
	expect(await teach.findByText("Sea")).toBeTruthy();
	expect(screen.queryByTestId("folder-error")).toBeNull();
	const [folder] = store.sync.organization.read().folders;
	await waitFor(() => expect(store.sync.families.folders().get(id)).toBe(folder!.id));
});

it("the Practice tab has the due steps of this phone, and a tap starts the practice", async () => {
	const { id } = store.chats.createChat("Tides");
	store.chats.saveTree(id, TREE);
	store.chats.saveMessages(id, taught(Date.now() - 3 * 24 * 60 * 60 * 1000));
	mockPhone.engine = scriptedEngine([
		[call("problem", { statement: "Why two tides?", mode: "recall", modelSolution: "The Moon." })],
	]).engine;
	await renderRouter(APP, { initialUrl: "/practice" });
	const tab = await inTab("practice");
	expect(await tab.findByTestId("due-text-a")).toHaveTextContent("New · Overdue by 2 days");
	expect(tab.queryByTestId("due-offline")).toBeNull();
	await fireEvent.press(tab.getByTestId("due-step-a"));
	await waitFor(() => {
		const made = store.chats.listChats().find((c) => c.kind === "practice");
		expect(store.chats.getChat(made?.id ?? "")?.practiceSource).toEqual({
			...{ lessonChatId: id, stepIds: ["a"] },
		});
		expect(made!.pendingProblem).toBe(true);
	});
});

it("a lesson of a computer has no delete, and no request goes to the computer", async () => {
	mockKeychain.set("lh.flags.v1", JSON.stringify({ v: 1, overrides: {} }));
	mockKeychain.set("lh.connection.v1", pairedConnection());
	const mac = new FakeMac();
	const id = mac.add("Indexes");
	const requests: string[] = [];
	globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		requests.push(init?.method ?? "GET");
		return mac.handle(url, init);
	}) as unknown as typeof fetch;
	await openMenu(id);
	expect(screen.getByTestId("menu-move")).toBeTruthy();
	expect(screen.getByTestId("menu-rename")).toBeTruthy();
	expect(screen.queryByTestId("menu-delete")).toBeNull();
	expect(requests).not.toContain("DELETE");
});
