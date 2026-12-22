import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ComponentProps } from "react";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { renderToString } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Chat } from "../src/components/chat.tsx";
import { ActivityProvider } from "../src/components/activity-dock.tsx";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";
import { PluginsProvider } from "../src/components/plugins.tsx";
import { ServerEventsProvider } from "../src/components/server-events.tsx";
import { AppearanceProvider } from "../src/components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../src/components/settings/settings-dialog.tsx";
import { SidebarProvider } from "../src/components/sidebar.tsx";
import { DEFAULT_THEME } from "@orbitutor/core/themes";

// `next dev` server-renders every chat page with React's development build,
// which seals each useRef object (Object.seal). A property assigned to a ref
// afterwards throws "object is not extensible" and the page returns 500.
// Production builds skip the seal, so only dev broke. This renders the chat
// the same way, inside the providers app/layout.tsx and AppShell give it.
function renderChat(props: Partial<ComponentProps<typeof Chat>> = {}): string {
		const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
		return renderToString(
			<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/chat/chat_dev_render">
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
						<SidebarProvider>
							<ActivityProvider>
								<InteractionLayersProvider>
									<SettingsDialogProvider>
										<Chat chatId="chat_dev_render" title="Dev render" kind="teach" initialMessages={[]} initialConfigured={false} {...props} />
									</SettingsDialogProvider>
								</InteractionLayersProvider>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			</PathnameContext.Provider>
			</AppRouterContext.Provider>,
		);
}

describe("chat server render (React development build)", () => {
	it("renders an empty teaching chat without throwing", () => {
		assert.match(renderChat(), /Dev render/);
	});
});

// Slice L5: the server refuses a problem over the limit of a warm-up, so the
// chat must not offer one more.
describe("the practice pause at the problem limit", () => {
	const problem = (n: number) => [
		{ id: `p${n}`, role: "assistant", stopReason: "toolUse", timestamp: 1, content: [{ type: "toolCall", id: `call_p${n}`, name: "problem", arguments: { statement: "Why?", mode: "recall", modelSolution: "So." } }] },
		{ id: `rp${n}`, role: "toolResult", toolCallId: `call_p${n}`, toolName: "problem", content: [], isError: false, timestamp: 2 },
		{ id: `c${n}`, role: "assistant", stopReason: "toolUse", timestamp: 3, content: [{ type: "toolCall", id: `call_c${n}`, name: "conclude", arguments: { outcome: "solved", verdict: "Good.", rung: null, missClass: null, retest: false } }] },
		{ id: `rc${n}`, role: "toolResult", toolCallId: `call_c${n}`, toolName: "conclude", content: [], isError: false, timestamp: 4 },
		{ id: `e${n}`, role: "assistant", stopReason: "stop", timestamp: 5, content: [{ type: "text", text: "Well done." }] },
	] as unknown as LhMessage[];
	const source = { lessonChatId: "chat_1", stepIds: ["a"], maxProblems: 2 };
	const offersNext = (messages: LhMessage[]) => /press Enter for the next one/.test(renderChat({ kind: "practice", practiceSource: source, initialMessages: messages }));

	it("offers the next problem before the limit, not at the limit", () => {
		assert.equal(offersNext(problem(1)), true);
		assert.equal(offersNext([...problem(1), ...problem(2)]), false);
	});
});
