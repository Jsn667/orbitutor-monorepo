/**
 * Slice L4: the anchors that the real chat draws for "Show in chat"
 * (src/components/chat.tsx). Each teacher message has one DOM id, at its
 * first text, or at its first answered question when it has no text.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderToString } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import type { LhMessage } from "@orbitutor/core";
import { DEFAULT_THEME } from "@orbitutor/core/themes";
import { Chat } from "../src/components/chat.tsx";
import { ActivityProvider } from "../src/components/activity-dock.tsx";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";
import { PluginsProvider } from "../src/components/plugins.tsx";
import { ServerEventsProvider } from "../src/components/server-events.tsx";
import { AppearanceProvider } from "../src/components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../src/components/settings/settings-dialog.tsx";
import { SidebarProvider } from "../src/components/sidebar.tsx";
import { testRouter } from "./helpers/test-router.tsx";

const teacher = (id: string, content: unknown[]) => ({ id, role: "assistant", content, stopReason: "stop", timestamp: 0 }) as unknown as LhMessage;
const explain = (id: string, question: string) => ({ type: "toolCall", id, name: "explain", arguments: { question, nodeId: "a" } });
const answered = (callId: string, question: string) =>
	({ id: `r_${callId}`, role: "toolResult", toolCallId: callId, toolName: "explain", content: [{ type: "text", text: "ok" }], details: { kind: "explain", tool: "explain", questionText: question, dontKnow: false, answers: [], text: "Because." }, isError: false, timestamp: 0 }) as unknown as LhMessage;

const draw = (messages: LhMessage[]) =>
	renderToString(
		<AppRouterContext.Provider value={testRouter().router}>
			<PathnameContext.Provider value="/chat/chat_anchors">
				<ServerEventsProvider>
					<PluginsProvider>
						<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
							<SidebarProvider>
								<ActivityProvider>
									<InteractionLayersProvider>
										<SettingsDialogProvider>
											<Chat chatId="chat_anchors" title="Anchors" kind="teach" initialMessages={messages} initialConfigured={false} />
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

it("draws one anchor for each teacher message, also when the message is only an answered question", () => {
	const html = draw([
		teacher("m1", [{ type: "text", text: "Opening words." }, { type: "text", text: "More words." }, explain("q1", "Question one?")]),
		answered("q1", "Question one?"),
		teacher("m2", [explain("q2", "Question two?")]),
		answered("q2", "Question two?"),
		teacher("m3", [{ type: "text", text: "Closing words." }]),
	]);
	assert.deepEqual([...html.matchAll(/ id="(message-[^"]+)"/g)].map((m) => m[1]), ["message-m1", "message-m2", "message-m3"]);
	const between = (from: string, to: string) => html.slice(html.indexOf(`id="${from}"`), html.indexOf(`id="${to}"`));
	assert.match(between("message-m1", "message-m2"), /Opening words\./);
	assert.match(between("message-m2", "message-m3"), /Question two\?/);
	// The opaque card covers a background: its anchor gets the highlight over it (styles.css).
	assert.match(html, /id="message-m2" class="lh-source-card /);
	assert.match(readFileSync(new URL("../src/styles.css", import.meta.url), "utf8"), /\.lh-source-card\.lh-source-highlight::after \{[^}]*var\(--foreground\)/);
	assert.doesNotMatch(between("message-m2", "message-m3"), /Question one\?/);
});
