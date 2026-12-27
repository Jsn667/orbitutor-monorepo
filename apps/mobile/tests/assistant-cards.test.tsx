/** The cards of the assistants in the lesson (issue 12 F1), from the record and the jobs of a session. */
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { router } from "expo-router";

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
	const doFetch = jest.fn(async () => {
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
