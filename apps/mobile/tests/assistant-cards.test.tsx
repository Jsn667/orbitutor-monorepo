/** The cards of the assistants in the lesson (issue 12 F1), from the record and the jobs of a session. */
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { router } from "expo-router";
import { Dimensions, StyleSheet } from "react-native";

import { AssistantRow, LessonProvider } from "@/components/assistant-cards";
import type { JobRecord, LhViewMessage } from "@/lib/shared";
import { transcriptRows } from "@/lib/transcript";
import type { AssistantRows } from "@/lib/assistants";

const mockListeners = new Map<string, (p: object) => void>();
const mockHub = {
	subscribe: (type: string, listener: (p: object) => void) => {
		mockListeners.set(type, listener);
		return () => mockListeners.delete(type);
	},
	onResync: () => () => {},
};
jest.mock("@/lib/server-events-context", () => ({ useEventHub: () => mockHub }));
const mockMode = { value: "onPhone" };
jest.mock("@/lib/flags-context", () => ({ useMode: () => mockMode.value }));
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));

const mockEnd = jest.fn(async () => new Response("{}"));
const NOW = Date.parse("2026-12-27T10:00:24.000Z");
const RAW = "401 Incorrect API key sk-secret";
beforeEach(() => {
	mockMode.value = "onPhone";
	jest.useFakeTimers({ now: NOW });
});
afterEach(() => jest.useRealTimers());

const start = (tool: string, state = "output-available") =>
	({
		id: "m1",
		role: "assistant",
		parts: [{ type: `tool-${tool}`, toolCallId: "call_1", state, output: "Dispatched (job j)." }],
	}) as unknown as LhViewMessage;
const result = (data: object, type = "data-subagent-artifact") =>
	({
		id: "steer_j",
		role: "user",
		metadata: { subagentResult: { toolCallId: "call_1" } },
		parts: [
			{ type: "text", text: "for the teacher" },
			{ type, id: "sa_j", data },
		],
	}) as unknown as LhViewMessage;
const job = (patch: Partial<JobRecord>) =>
	({
		id: "j",
		kind: "demo",
		chatId: "c",
		toolCallId: "call_1",
		status: "running",
		activity: "run_demo: clean",
		createdAt: "2026-12-27T10:00:00.000Z",
		updatedAt: "2026-12-27T10:00:00.000Z",
		...patch,
	}) as JobRecord;

async function draw(messages: LhViewMessage[], jobs: JobRecord[] | Error = []) {
	const state = { jobs };
	const doFetch = jest.fn(async (path: string) => {
		if (path === "/api/activity/abort") return mockEnd();
		if (state.jobs instanceof Error) throw state.jobs;
		return new Response(JSON.stringify({ jobs: state.jobs }));
	});
	const actions = { chatId: "c", fetch: doFetch as never, sendText: async () => true };
	await render(
		<LessonProvider value={actions}>
			{(transcriptRows(messages) as AssistantRows[]).map((row) => (
				<AssistantRow key={row.id} row={row} />
			))}
		</LessonProvider>,
	);
	await act(async () => {});
	return { state, doFetch };
}

it("shows a running assistant with its time and its work, then its end", async () => {
	const { state } = await draw([start("demo")], [job({})]);
	expect(screen.getByText("Demo agent · 24s")).toBeTruthy();
	expect(screen.getByText("run_demo: clean")).toBeTruthy();
	await act(() => jest.advanceTimersByTimeAsync(2000));
	expect(screen.getByText("Demo agent · 26s")).toBeTruthy();
	state.jobs = [job({ status: "done", activity: "finished" })];
	await act(async () => {
		mockListeners.get("jobs-changed")!({ chatId: "other" });
		await jest.advanceTimersByTimeAsync(500);
	});
	expect(screen.queryByText("Demo agent finished")).toBeNull();
	await act(async () => {
		mockListeners.get("jobs-changed")!({ chatId: "c" });
		await jest.advanceTimersByTimeAsync(500);
	});
	expect(screen.getByText("Demo agent finished")).toBeTruthy();
});

it.each([
	["research", "Research agent"],
	["visual", "Figure agent"],
	["pdf", "PDF reader"],
])("%s: says that it failed, without the text of the error", async (tool, name) => {
	await draw([start(tool)], [job({ status: "error", error: RAW, activity: "failed" })]);
	expect(screen.getByText(`${name} failed`)).toBeTruthy();
	expect(screen.queryByText(/sk-secret/)).toBeNull();
});

it.each([
	"No model configured — set up your models first (missing: vision)",
	"No OpenAI key is set — add one in Settings → Keys",
])("needs model setup: the button opens the setup (%s)", async (error) => {
	await draw([start("visual")], [job({ status: "error", error })]);
	expect(screen.getByText("Figure agent needs model setup")).toBeTruthy();
	await fireEvent.press(screen.getByText("Set up models"));
	expect(router.push).toHaveBeenCalledWith("/setup-models");
});

it("a lesson of the computer has no button for the setup of the phone", async () => {
	mockMode.value = "macRemote";
	await draw(
		[start("visual")],
		[job({ status: "error", error: "No model configured — set up your models first" })],
	);
	expect(screen.getByText("Figure agent needs model setup")).toBeTruthy();
	expect(screen.queryByText("Set up models")).toBeNull();
});

it("with no jobs, the lesson itself says how the assistant ended", async () => {
	const figure = { kind: "visual", result: { svg: "<svg/>" } };
	await draw([start("visual"), result(figure)].slice(0, 2), new Error("offline"));
	expect(screen.getByText("Figure agent finished")).toBeTruthy();
	await screen.unmount();
	await draw([start("visual"), result({ kind: "visual", result: { svg: "" } })]);
	expect(screen.getByText("Figure agent failed")).toBeTruthy();
	await screen.unmount();
	await draw([start("visual")]);
	expect(screen.getByText("Dispatched…")).toBeTruthy();
});

describe("the button that ends an assistant", () => {
	const button = () => screen.getByRole("button", { name: "End Demo agent" });
	beforeEach(() => mockEnd.mockReset().mockImplementation(async () => new Response("{}")));

	it("ends the work of this assistant, one time", async () => {
		const { state, doFetch } = await draw([start("demo")], [job({})]);
		await fireEvent.press(button());
		await fireEvent.press(button());
		const asked = doFetch.mock.calls.filter(([path]) => path === "/api/activity/abort");
		expect(asked).toHaveLength(1);
		const [, init] = asked[0] as unknown as [string, RequestInit];
		expect(init.method).toBe("POST");
		expect(JSON.parse(String(init.body))).toEqual({ kind: "job", id: "j" });
		expect(button().props.accessibilityState).toMatchObject({ busy: true });
		state.jobs = [job({ status: "error", activity: "aborted", error: "Aborted by learner" })];
		await act(async () => {
			mockListeners.get("jobs-changed")!({ chatId: "c" });
			await jest.advanceTimersByTimeAsync(500);
		});
		expect(screen.queryByRole("button")).toBeNull();
	});

	it.each([
		["the request fails", () => Promise.reject(new TypeError(RAW))],
		["the answer is an error", async () => new Response(RAW, { status: 500 })],
	])("says that it did not work when %s", async (_, answer) => {
		mockEnd.mockImplementationOnce(answer);
		await draw([start("demo")], [job({})]);
		await fireEvent.press(button());
		expect(screen.getByText("Abort failed. Try again.")).toBeTruthy();
		await fireEvent.press(button());
		expect(screen.queryByText("Abort failed. Try again.")).toBeNull();
		expect(mockEnd).toHaveBeenCalledTimes(2);
	});

	it("shows no error when the work ended already", async () => {
		mockEnd.mockImplementationOnce(async () => new Response("{}", { status: 409 }));
		await draw([start("demo")], [job({})]);
		await fireEvent.press(button());
		expect(screen.queryByText("Abort failed. Try again.")).toBeNull();
	});

	it("has a touch area of 44 by 44 points", async () => {
		await draw([start("demo")], [job({})]);
		const { width, height } = StyleSheet.flatten(button().props.style);
		expect([width, height]).toEqual([44, 44]);
	});

	it("is not there before the job is known", async () => {
		await draw([start("demo")]);
		expect(screen.queryByRole("button")).toBeNull();
	});
});

it("the setup button is under the text at the accessibility text sizes", async () => {
	const window = Dimensions.get("window");
	const jobs = [job({ status: "error", error: "No model configured — set up your models first" })];
	for (const [fontScale, direction] of [
		[1.353, "row"],
		[1.786, undefined],
	] as const) {
		await act(async () => Dimensions.set({ window: { ...window, fontScale } }));
		await draw([start("visual")], jobs);
		const [row] = screen.getAllByTestId(/^assistant-/);
		expect(StyleSheet.flatten(row!.props.style).flexDirection).toBe(direction);
		expect(screen.getByText("Figure agent needs model setup")).toBeTruthy();
		await screen.unmount();
	}
	await act(async () => Dimensions.set({ window }));
});

it("after an end there is one row, before and after the teacher knows it", async () => {
	const ended = [job({ status: "error", activity: "aborted", error: "Aborted by learner" })];
	const steer = result(
		{ kind: "demo", toolCallId: "call_1", aborted: true },
		"data-subagent-aborted",
	);
	for (const [messages, jobs] of [
		[[start("demo")], ended],
		[[start("demo"), steer], ended],
		[[start("demo"), steer], []],
	] as const) {
		await draw([...messages], [...jobs]);
		expect(screen.getAllByText(/Demo agent/)).toHaveLength(1);
		expect(screen.getByText("Demo agent aborted by the learner")).toBeTruthy();
		await screen.unmount();
	}
});

it("an assistant that the computer lost is one row too", async () => {
	const lost = { kind: "demo", toolCallId: "call_1", failure: RAW };
	await draw([start("demo"), result(lost, "data-subagent-aborted")]);
	expect(screen.getAllByText(/Demo agent/)).toHaveLength(1);
	expect(screen.getByText("Demo agent failed")).toBeTruthy();
});

it("a start that the tool refused stays the quiet tool line", () => {
	expect(transcriptRows([start("demo", "output-error")])[0]!.kind).toBe("tool");
});

it("research: one line, and a tap opens the brief", async () => {
	const brief = "The Moon pulls.";
	await draw([result({ kind: "research", result: { brief, sources: [{}, {}] } })]);
	expect(screen.queryByText(brief)).toBeNull();
	await fireEvent.press(screen.getByText(/^Research complete · 2 sources/));
	expect(screen.getByText(brief)).toBeTruthy();
	expect(screen.queryByText("for the teacher")).toBeNull();
});

it("research that failed does not show the text of the error", async () => {
	const data = { kind: "research", result: { brief: `Research failed: ${RAW}`, sources: [] } };
	await draw([start("research"), result(data)]);
	expect(screen.getByText("No research result")).toBeTruthy();
	expect(screen.queryByText(/sk-secret/)).toBeNull();
});

it("a stopped assistant is one quiet line, not a message of the learner", async () => {
	await draw([result({ kind: "demo", aborted: true }, "data-subagent-aborted")]);
	expect(screen.getByText("Demo agent aborted by the learner")).toBeTruthy();
	await screen.unmount();
	await draw([result({ kind: "demo", failure: RAW }, "data-subagent-aborted")]);
	expect(screen.getByText("Demo agent failed")).toBeTruthy();
	expect(screen.queryByText(/sk-secret/)).toBeNull();
});
