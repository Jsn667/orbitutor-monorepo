/**
 * Slice L2 on the phone: the step card in the Plan sheet and practice from
 * plan steps (src/components/step-card.tsx, src/lib/practice-start.ts,
 * docs/ISSUES.md L2 error states).
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";

import { PlanSheet } from "@/components/plan-sheet";
import { OPEN_WAIT_MS, usePracticeStarter } from "@/components/step-card";
import { MacFetchContext } from "@/lib/connection-context";
import { createFlagStore, type ModeId } from "@/lib/feature-flags";
import { FlagsProvider } from "@/lib/flags-context";
import type { PlanStep } from "@/lib/plan";
import { startStepPractice } from "@/lib/practice-start";
import { clearLastKnownSteps } from "@/lib/practice-steps";
import { OpeningPrompts } from "@/lib/sessions";
import type { PlanTree } from "@/lib/shared";

// The sheet is not in a navigator here: no focus event comes.
jest.mock("expo-router", () => ({ router: { push: () => {} }, useFocusEffect: () => {} }));

const tree: PlanTree = {
	version: 1,
	nodes: [
		{ id: "a", title: "Alpha", summary: "The first idea." },
		{ id: "b", title: "Beta" },
		{ id: "c", title: "Gamma" },
	] as PlanTree["nodes"],
	edges: [] as PlanTree["edges"],
};
const steps: PlanStep[] = [
	{ id: "a", title: "Alpha", summary: "The first idea.", depth: 0, status: "done" },
	{ id: "b", title: "Beta", depth: 0, status: "done" },
	{ id: "c", title: "Gamma", depth: 0, status: "current" },
];
const day = 24 * 3600 * 1000;
const at = (days: number) => new Date(Date.now() + days * day).toISOString();
const good = {
	lessonChatId: "chat_1",
	steps: [
		{ stepId: "a", level: "new", completedAt: null, dueAt: at(1), sessions: 0 },
		{ stepId: "b", level: "weak", completedAt: null, dueAt: at(-2), sessions: 2 },
	],
};

type Answer = { status: number; body: unknown } | "offline";

function computer(chats: Answer, stepsAnswer: Answer = { status: 200, body: good }) {
	const posts: unknown[] = [];
	const answer = (a: Answer) => {
		if (a === "offline") throw new TypeError("Network request failed");
		return new Response(JSON.stringify(a.body), {
			status: a.status,
			headers: { "content-type": "application/json" },
		});
	};
	const fetchImpl = (async (url: string, init?: RequestInit) => {
		if (url.startsWith("/api/practice/steps")) return answer(stepsAnswer);
		if (url === "/api/chats") {
			posts.push(JSON.parse(String(init?.body)));
			return answer(chats);
		}
		return answer({ status: 404, body: {} });
	}) as unknown as typeof fetch;
	return { posts, fetchImpl };
}

async function flagStore(mode: ModeId) {
	let saved: string | null = null;
	const store = createFlagStore({
		defaults: { macRemote: true, onPhone: true, cloudHost: false },
		storage: {
			read: async () => saved,
			write: async (value) => void (saved = value),
			clear: async () => void (saved = null),
		},
	});
	await store.load();
	await store.choose(mode);
	return store;
}

async function showSheet(fetchImpl: typeof fetch, mode: ModeId = "macRemote") {
	const onClose = jest.fn();
	const onOpenSession = jest.fn();
	const store = await flagStore(mode);
	const sheet = (visible: boolean) => (
		<FlagsProvider store={store}>
			<MacFetchContext value={fetchImpl}>
				<PlanSheet
					visible={visible}
					steps={steps}
					tree={tree}
					id="chat_1"
					onClose={onClose}
					onOpenSession={onOpenSession}
				/>
			</MacFetchContext>
		</FlagsProvider>
	);
	await render(sheet(true));
	const hide = async () => void (await screen.rerender(sheet(false)));
	const show = async () => void (await screen.rerender(sheet(true)));
	return { onClose, onOpenSession, hide, show };
}

beforeEach(() => clearLastKnownSteps());

describe("startStepPractice", () => {
	it("makes the practice session with the source and keeps its first message", async () => {
		const mac = computer({ status: 201, body: { id: "chat_p1", title: "Practice: Alpha" } });
		const prompts = new OpeningPrompts();
		const id = await startStepPractice(
			mac.fetchImpl,
			{ lessonChatId: "chat_1", stepIds: ["a"] },
			["Alpha"],
			prompts,
		);
		expect(id).toBe("chat_p1");
		expect(mac.posts).toEqual([
			{
				title: 'Practice the step "Alpha" with me.',
				kind: "practice",
				practiceSource: { lessonChatId: "chat_1", stepIds: ["a"] },
			},
		]);
		expect(prompts.take("chat_p1")).toBe('Practice the step "Alpha" with me.');
	});

	it("refuses a session id that is not valid", async () => {
		const mac = computer({ status: 201, body: { id: "../x" } });
		await expect(
			startStepPractice(mac.fetchImpl, { lessonChatId: "chat_1", stepIds: ["a"] }, ["Alpha"]),
		).rejects.toThrow("The computer sent an invalid session.");
	});
});

describe("the lock of a practice start", () => {
	const source = { lessonChatId: "chat_1", stepIds: ["a"] };
	const starter = async (chats: Answer, onOpen: () => void = () => {}) => {
		const mac = computer(chats);
		const hook = await renderHook(() => usePracticeStarter(mac.fetchImpl, onOpen, true));
		const start = () => hook.result.current.start(source, ["Alpha"]);
		return { posts: mac.posts, hook, start };
	};

	it("makes one practice for two taps before the next render", async () => {
		const { posts, start } = await starter({ status: 201, body: { id: "chat_p1" } });
		await act(async () => {
			start();
			start();
		});
		expect(posts).toHaveLength(1);
	});

	it("stays after the open, and ends when the push did nothing", async () => {
		jest.useFakeTimers();
		try {
			const onOpen = jest.fn();
			const { posts, hook, start } = await starter(
				{ status: 201, body: { id: "chat_p1" } },
				onOpen,
			);
			await act(async () => start());
			expect(onOpen).toHaveBeenCalledTimes(1);
			expect(hook.result.current.busy).toBe(true);
			await act(async () => jest.advanceTimersByTimeAsync(OPEN_WAIT_MS - 1));
			await act(async () => start());
			expect(posts).toHaveLength(1);
			await act(async () => jest.advanceTimersByTimeAsync(1));
			expect(hook.result.current.busy).toBe(false);
			await act(async () => start());
			expect(posts).toHaveLength(2);
		} finally {
			jest.useRealTimers();
		}
	});

	it("ends when the start fails", async () => {
		const { posts, hook, start } = await starter("offline");
		await act(async () => start());
		expect(hook.result.current.busy).toBe(false);
		await act(async () => start());
		expect(posts).toHaveLength(2);
	});
});

describe("the step card", () => {
	it("opens on a tap with the title, summary, ring, due text and sessions", async () => {
		await showSheet(computer({ status: 201, body: { id: "chat_p1" } }).fetchImpl);
		await screen.findByTestId("plan-step-ring-a");
		await fireEvent.press(screen.getByTestId("plan-step-b"));
		expect(screen.getByTestId("step-card-title")).toHaveTextContent("Beta");
		expect(screen.getByTestId("step-card-ring")).toBeTruthy();
		expect(screen.getByTestId("step-card-strength")).toHaveTextContent("Weak · Overdue by 2 days");
		expect(screen.getByTestId("step-card-sessions")).toHaveTextContent("2 practice sessions");
		await fireEvent.press(screen.getByTestId("step-card-close"));
		expect(screen.queryByTestId("step-card")).toBeNull();
	});

	it("shows the summary, and no practice button for a step that is not complete", async () => {
		await showSheet(computer({ status: 201, body: { id: "chat_p1" } }).fetchImpl);
		await screen.findByTestId("plan-step-ring-a");
		await fireEvent.press(screen.getByTestId("plan-step-a"));
		expect(screen.getByTestId("step-card-summary")).toHaveTextContent("The first idea.");
		expect(screen.getByTestId("step-card-sessions")).toHaveTextContent("No practice sessions yet");
		// The card is modal: close it before another row.
		await fireEvent.press(screen.getByTestId("step-card-close"));
		await fireEvent.press(screen.getByTestId("plan-step-c"));
		expect(screen.getByTestId("step-card-not-complete")).toBeTruthy();
		expect(screen.queryByTestId("step-card-practice")).toBeNull();
	});

	it("practices one step: it closes the sheet and opens the new session", async () => {
		const mac = computer({ status: 201, body: { id: "chat_p1" } });
		const sheet = await showSheet(mac.fetchImpl);
		await screen.findByTestId("plan-step-ring-a");
		await fireEvent.press(screen.getByTestId("plan-step-a"));
		await fireEvent.press(screen.getByTestId("step-card-practice"));
		await waitFor(() => expect(sheet.onOpenSession).toHaveBeenCalledWith("chat_p1"));
		expect(sheet.onClose).toHaveBeenCalled();
		expect((mac.posts[0] as { practiceSource: unknown }).practiceSource).toEqual({
			lessonChatId: "chat_1",
			stepIds: ["a"],
		});
	});

	it("practices the whole topic: the most due steps first", async () => {
		const mac = computer({ status: 201, body: { id: "chat_p2" } });
		const sheet = await showSheet(mac.fetchImpl);
		await screen.findByTestId("plan-step-ring-a");
		await fireEvent.press(screen.getByTestId("plan-practice-topic"));
		await waitFor(() => expect(sheet.onOpenSession).toHaveBeenCalledWith("chat_p2"));
		expect(mac.posts[0]).toEqual({
			title: 'Practice these steps of the lesson with me: "Beta", "Alpha".',
			kind: "practice",
			practiceSource: { lessonChatId: "chat_1", stepIds: ["b", "a"] },
		});
	});

	it("shows a clear message when a step left the plan (error state)", async () => {
		const mac = computer({
			status: 409,
			body: { error: "A step is no longer in the lesson plan. Open the plan again." },
		});
		const sheet = await showSheet(mac.fetchImpl);
		await screen.findByTestId("plan-step-ring-a");
		await fireEvent.press(screen.getByTestId("plan-step-a"));
		await fireEvent.press(screen.getByTestId("step-card-practice"));
		expect(await screen.findByTestId("step-card-error")).toHaveTextContent(
			"A step is no longer in the lesson plan. Close the plan, and then open it again.",
		);
		expect(sheet.onOpenSession).not.toHaveBeenCalled();
	});

	it("shows the setup message without model access (error state)", async () => {
		const mac = computer({
			status: 503,
			body: { error: "No model", code: "models_not_configured", missing: ["strong"] },
		});
		await showSheet(mac.fetchImpl);
		await screen.findByTestId("plan-step-ring-a");
		await fireEvent.press(screen.getByTestId("plan-practice-topic"));
		expect(await screen.findByTestId("plan-practice-error")).toHaveTextContent(
			"Your computer has no Strong model set. In OrbiTutor on the computer, open Settings, select a model, and then try again.",
		);
	});

	it("shows a clear message when the start fails (error state)", async () => {
		const mac = computer({
			status: 500,
			body: { error: "The practice could not start. Try again." },
		});
		await showSheet(mac.fetchImpl);
		await screen.findByTestId("plan-step-ring-a");
		await fireEvent.press(screen.getByTestId("plan-practice-topic"));
		expect(await screen.findByTestId("plan-practice-error")).toHaveTextContent(
			"The computer could not start the practice. Try again.",
		);
	});

	it("turns the buttons off when the phone cannot reach the computer (error state)", async () => {
		// A first good read, then the computer goes away: the last known data shows.
		const first = computer({ status: 201, body: { id: "x" } });
		await showSheet(first.fetchImpl);
		await screen.findByTestId("plan-step-ring-a");
		screen.unmount();
		const offline = computer("offline", "offline");
		await showSheet(offline.fetchImpl);
		await screen.findByTestId("plan-strength-error");
		expect(screen.getByTestId("plan-practice-offline")).toHaveTextContent(
			"Practice needs your computer. Connect to it, and then try again.",
		);
		expect(screen.getByTestId("plan-practice-topic")).toBeDisabled();
		await fireEvent.press(screen.getByTestId("plan-step-a"));
		expect(screen.getByTestId("step-card-practice")).toBeDisabled();
		expect(screen.getByTestId("step-card-offline")).toBeTruthy();
		await fireEvent.press(screen.getByTestId("step-card-practice"));
		expect(offline.posts).toEqual([]);
	});

	it("names the computer, not the step, on a first open with no connection (error state)", async () => {
		await showSheet(computer("offline", "offline").fetchImpl);
		await screen.findByTestId("plan-strength-error");
		await fireEvent.press(screen.getByTestId("plan-step-a"));
		expect(screen.getByTestId("step-card-offline")).toHaveTextContent(
			/Practice needs your computer/,
		);
		expect(screen.queryByTestId("step-card-not-complete")).toBeNull();
	});

	it("shows the computer's own error when it answers but cannot read the data (error state)", async () => {
		const broken: Answer = {
			status: 500,
			body: { error: "The practice data could not be read." },
		};
		await showSheet(computer({ status: 201, body: { id: "x" } }, broken).fetchImpl);
		await screen.findByTestId("plan-strength-error");
		await fireEvent.press(screen.getByTestId("plan-step-a"));
		expect(screen.getByTestId("step-card-load-error")).toHaveTextContent(
			"The computer could not read the practice data. Try again later.",
		);
		expect(screen.queryByTestId("step-card-not-complete")).toBeNull();
		expect(screen.queryByTestId("step-card-offline")).toBeNull();
	});

	it("still practices from the last known data when only the read failed", async () => {
		await showSheet(computer({ status: 201, body: { id: "x" } }).fetchImpl);
		await screen.findByTestId("plan-step-ring-a");
		screen.unmount();
		const mac = computer({ status: 201, body: { id: "chat_p3" } }, { status: 500, body: {} });
		const sheet = await showSheet(mac.fetchImpl);
		await screen.findByTestId("plan-strength-error");
		expect(screen.queryByTestId("plan-practice-offline")).toBeNull();
		await fireEvent.press(screen.getByTestId("plan-practice-topic"));
		await waitFor(() => expect(sheet.onOpenSession).toHaveBeenCalledWith("chat_p3"));
	});

	it("does not open the practice after the sheet closed during a slow start", async () => {
		let answer!: (res: Response) => void;
		const mac = computer({ status: 201, body: { id: "x" } });
		const slow = (async (url: string, init?: RequestInit) =>
			url === "/api/chats"
				? new Promise<Response>((resolve) => (answer = resolve))
				: mac.fetchImpl(url, init)) as unknown as typeof fetch;
		const sheet = await showSheet(slow);
		await screen.findByTestId("plan-step-ring-a");
		await fireEvent.press(screen.getByTestId("plan-practice-topic"));
		await sheet.hide();
		await act(async () =>
			answer(new Response(JSON.stringify({ id: "chat_late" }), { status: 201 })),
		);
		expect(sheet.onOpenSession).not.toHaveBeenCalled();
		// The start did not open, so the opened sheet can start again.
		await sheet.show();
		expect(screen.getByTestId("plan-practice-topic")).toBeEnabled();
	});

	it("starts a practice for a lesson that runs on this phone", async () => {
		const phone = computer({ status: 200, body: { id: "chat_p9" } });
		const sheet = await showSheet(phone.fetchImpl, "onPhone");
		await screen.findByTestId("plan-step-ring-a");
		await fireEvent.press(screen.getByTestId("plan-step-a"));
		await fireEvent.press(screen.getByTestId("step-card-practice"));
		await waitFor(() => expect(sheet.onOpenSession).toHaveBeenCalledWith("chat_p9"));
	});
});
