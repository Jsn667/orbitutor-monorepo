"use client";
import type { ReactNode } from "react";
import { AppSlotsProvider, type AppSlots } from "@orbitutor/ui/components/app-slots.tsx";
import { ChatGPTBackgroundAccess, ChatGPTConnection, ChatGPTUIProvider } from "./settings/chatgpt-connection.tsx";
import { NativeSubscriptionBackgroundAccess, NativeSubscriptionConnection, NativeSubscriptionUIProvider } from "./settings/subscription-connections.tsx";
import { ClaudeCodeInstallationStatus } from "./settings/claude-code-status.tsx";
import { UpdateSettings } from "./settings/update-settings.tsx";

/** The desktop's UI in the shared screens' slots (@orbitutor/ui AppSlots). */
export const DESKTOP_SLOTS: AppSlots = {
	SubscriptionProviders: ({ children }) => <ChatGPTUIProvider><NativeSubscriptionUIProvider>{children}</NativeSubscriptionUIProvider></ChatGPTUIProvider>,
	ChatGPTConnection,
	NativeSubscriptionConnection,
	SubscriptionBackgroundAccess: ({ provider }) => <><ChatGPTBackgroundAccess provider={provider} /><NativeSubscriptionBackgroundAccess provider={provider} /></>,
	ClaudeCodeStatus: ClaudeCodeInstallationStatus,
	UpdateSettings,
};

export function DesktopSlots({ children }: { children: ReactNode }) {
	return <AppSlotsProvider slots={DESKTOP_SLOTS}>{children}</AppSlotsProvider>;
}
