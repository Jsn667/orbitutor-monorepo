/**
 * Slice L1 on the phone: the Plan sheet and the strength rings
 * (src/components/plan-sheet.tsx, docs/ISSUES.md L1 error states). The
 * read goes to the computer only in the "On computer" mode, and only with a
 * lesson id. A body that the phone cannot read shows its error and no ring.
 */
import { render, screen, waitFor } from "@testing-library/react-native";

import { PlanSheet } from "@/components/plan-sheet";
import { MacFetchContext } from "@/lib/connection-context";
import { createFlagStore, type ModeId } from "@/lib/feature-flags";
import { FlagsProvider } from "@/lib/flags-context";
import type { PlanStep } from "@/lib/plan";
import { clearLastKnownSteps } from "@/lib/practice-steps";
import type { PlanTree } from "@/lib/shared";

// The sheet is not in a navigator here: no focus event comes.
jest.mock("expo-router", () => ({ router: { push: () => {} }, useFocusEffect: () => {} }));

const tree: PlanTree = {
	version: 1,
	nodes: [
		{ id: "a", title: "Alpha" },
		{ id: "b", title: "Beta" },
	] as PlanTree["nodes"],
	edges: [{ from: "a", to: "b" }] as PlanTree["edges"],
};
const steps: PlanStep[] = [
	{ id: "a", title: "Alpha", depth: 0, status: "done" },
	{ id: "b", title: "Beta", depth: 1, status: "current" },
];
const due = new Date(Date.now() + 24 * 3600 * 1000).toISOString();

function computer(body: unknown) {
	const calls: string[] = [];
	const fetchImpl = (async (url: string) => {
		calls.push(url);
		return new Response(JSON.stringify(body), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}) as unknown as typeof fetch;
	return { calls, fetchImpl };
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

async function showSheet(mode: ModeId, fetchImpl: typeof fetch, id: string | undefined) {
	const store = await flagStore(mode);
	await render(
		<FlagsProvider store={store}>
			<MacFetchContext value={fetchImpl}>
				<PlanSheet visible steps={steps} tree={tree} id={id} onClose={jest.fn()} />
			</MacFetchContext>
		</FlagsProvider>,
	);
}

const good = {
	lessonChatId: "chat_1",
	steps: [{ stepId: "a", level: "new", completedAt: null, dueAt: due, sessions: 0 }],
};

beforeEach(() => clearLastKnownSteps());

describe("the Plan sheet strength rings", () => {
	it("shows the ring of a complete step in the On computer mode", async () => {
		const mac = computer(good);
		await showSheet("macRemote", mac.fetchImpl, "chat_1");
		expect(await screen.findByTestId("plan-step-ring-a")).toBeTruthy();
		expect(screen.getByTestId("plan-step-strength-a")).toHaveTextContent("New · Due tomorrow");
		expect(screen.getByLabelText("Alpha. Done. New · Due tomorrow.")).toBeTruthy();
		expect(screen.queryByTestId("plan-step-ring-b")).toBeNull();
		expect(mac.calls).toEqual(["/api/practice/steps?lesson=chat_1"]);
	});

	it("does not read and shows no ring for a lesson that runs on the phone (error state: solo lessons)", async () => {
		const mac = computer(good);
		await showSheet("onPhone", mac.fetchImpl, "chat_1");
		expect(screen.getByTestId("plan-step-a")).toBeTruthy();
		// Let a read that must not happen settle.
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mac.calls).toEqual([]);
		expect(screen.queryByTestId("plan-step-ring-a")).toBeNull();
		expect(screen.queryByTestId("plan-strength-error")).toBeNull();
	});

	it("does not read without a lesson id", async () => {
		const mac = computer(good);
		await showSheet("macRemote", mac.fetchImpl, undefined);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mac.calls).toEqual([]);
		expect(screen.queryByTestId("plan-step-ring-a")).toBeNull();
	});

	it("shows the update error and no ring for a body that is not valid (error state: a bad body)", async () => {
		const mac = computer({ lessonChatId: "chat_1", steps: "nope" });
		await showSheet("macRemote", mac.fetchImpl, "chat_1");
		await waitFor(() =>
			expect(screen.getByTestId("plan-strength-error")).toHaveTextContent(
				"The computer sent step data that the phone cannot read. Update OrbiTutor on the computer.",
			),
		);
		expect(screen.queryByTestId("plan-step-ring-a")).toBeNull();
		// Nothing is known yet, so there is no "Last updated" line.
		expect(screen.queryByTestId("plan-strength-updated")).toBeNull();
	});
});
