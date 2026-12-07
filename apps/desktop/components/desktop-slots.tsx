"use client";
import type { ReactNode } from "react";
import { AppFactsProvider, useAppFacts, useAppSlots, type AppSlots } from "@orbitutor/ui/providers";
import { ChatGPTBackgroundAccess, ChatGPTConnection, ChatGPTUIProvider } from "./settings/chatgpt-connection.tsx";
import { NativeSubscriptionBackgroundAccess, NativeSubscriptionConnection, NativeSubscriptionUIProvider } from "./settings/subscription-connections.tsx";
import { ClaudeCodeInstallationStatus } from "./settings/claude-code-status.tsx";
import { UpdateSettings } from "./settings/update-settings.tsx";

/** The desktop's UI in the shared screens' slots (@orbitutor/ui providers.tsx AppSlots). */
export const DESKTOP_SLOTS: AppSlots = {
	SubscriptionProviders: ({ children }) => <ChatGPTUIProvider><NativeSubscriptionUIProvider>{children}</NativeSubscriptionUIProvider></ChatGPTUIProvider>,
	ChatGPTConnection,
	NativeSubscriptionConnection,
	SubscriptionBackgroundAccess: ({ provider }) => <><ChatGPTBackgroundAccess provider={provider} /><NativeSubscriptionBackgroundAccess provider={provider} /></>,
	ClaudeCodeStatus: ClaudeCodeInstallationStatus,
	UpdateSettings,
};

/** Adds the desktop slots to the facts and slots already provided above (the
 * hosted ones while hosted mode runs from this app, restructure D2). */
export function DesktopSlots({ children }: { children: ReactNode }) {
	const facts = useAppFacts(), slots = useAppSlots();
	return <AppFactsProvider facts={facts} slots={{ ...slots, ...DESKTOP_SLOTS }}>{children}</AppFactsProvider>;
}
