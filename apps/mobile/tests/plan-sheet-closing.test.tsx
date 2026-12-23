/**
 * The Plan sheet while it slides away: the session screen then gives it no
 * steps, and the sheet must not say that the lesson has no plan.
 */
import { render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { PlanSheet } from "@/components/plan-sheet";
import { createFlagStore } from "@/lib/feature-flags";
import { FlagsProvider } from "@/lib/flags-context";
import type { PlanStep } from "@/lib/plan";

// The sheet is not in a navigator here: no focus event comes.
jest.mock("expo-router", () => ({ router: { push: () => {} }, useFocusEffect: () => {} }));

// On iOS a modal shows its content until it is off the screen. The mock of
// React Native removes the content at once.
jest.mock("react-native/Libraries/Modal/Modal", () => ({
	__esModule: true,
	default: ({ children }: { children: ReactNode }) => children,
}));

const steps: PlanStep[] = [{ id: "a", title: "Alpha", depth: 0, status: "current" }];

it("keeps the plan while it closes, and says that there is no plan only when it is open", async () => {
	const store = createFlagStore({
		defaults: { macRemote: true, onPhone: true, cloudHost: false },
		storage: { read: async () => null, write: async () => {}, clear: async () => {} },
	});
	await store.load();
	const sheet = (visible: boolean, shown: PlanStep[] | null) => (
		<FlagsProvider store={store}>
			<PlanSheet visible={visible} steps={shown} tree={null} onClose={() => {}} />
		</FlagsProvider>
	);
	await render(sheet(true, steps));
	await screen.rerender(sheet(false, null));
	expect(screen.queryByTestId("plan-empty")).toBeNull();
	expect(screen.getByTestId("plan-step-a")).toBeTruthy();
	await screen.rerender(sheet(true, null));
	expect(screen.getByTestId("plan-empty")).toBeTruthy();
});
