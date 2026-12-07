"use client";
import { ThemeProvider } from "next-themes";
import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import type { NativeSubscriptionProviderId } from "@orbitutor/core";

/**
 * What the app tells the UI about itself: facts as props at the layout,
 * never a mode the UI reads (packages/server/HOOKS.md, "UI facts and
 * slots"). Without a provider (the desktop, every render test) every fact
 * is off and no slot renders.
 */
export interface AppFacts {
	/** Spike WS20 (apps/web skeleton): which app renders. */
	app?: "desktop" | "web";
	/** Spike WS20: the signed-in user's display name. */
	user?: { name: string };
	/** Below `DRAWER_BELOW` px the sidebar is an overlay drawer (phone widths). */
	sidebarDrawer?: boolean;
	/** Pathnames the app shell renders bare: no sidebar, plugin widgets or
	 *  shortcuts, which all read signed-in data (for example a sign-in page). */
	barePaths?: readonly string[];
}

/** App-supplied components the shared UI renders in fixed places. */
export interface AppSlots {
	/** First run: replaces Home and New session (their setup call to action
	 *  and dialog) while the model slots are not configured. Home passes
	 *  `onDone`. */
	Onboarding?: ComponentType<{ onDone?: () => void }>;
	/** The sidebar footer, below Settings (for example an account menu). */
	AccountMenu?: ComponentType;
	// The desktop's own UI (apps/desktop/components/desktop-slots.tsx).
	/** Wraps the settings and setup dialogs when a subscription sign-in can run here (subscriptionsAvailable). */
	SubscriptionProviders?: ComponentType<{ children: ReactNode }>;
	/** The ChatGPT row of the Subscriptions group (capability "on"). */
	ChatGPTConnection?: ComponentType<{ setup?: boolean; labelClassName?: string }>;
	/** A native subscription's row of the Subscriptions group (capability "on"). */
	NativeSubscriptionConnection?: ComponentType<{ providerId: NativeSubscriptionProviderId; labelClassName?: string }>;
	/** Under a background model slot: the control to allow its subscription's background use. */
	SubscriptionBackgroundAccess?: ComponentType<{ provider: string | undefined }>;
	/** Providers → External CLI (capability claudeCode "on"): the Claude Code CLI status and opt-in. */
	ClaudeCodeStatus?: ComponentType;
	/** Settings → General: the app's update settings. */
	UpdateSettings?: ComponentType<{ autoUpdate: boolean; onAutoUpdateChange: (on: boolean) => void }>;
}

const FactsContext = createContext<AppFacts>({});
const SlotsContext = createContext<AppSlots>({});
export const useAppFacts = () => useContext(FactsContext);
export const useAppSlots = () => useContext(SlotsContext);

/** The facts and slots alone (an app whose layout has its own theme setup). */
export function AppFactsProvider({ facts, slots = {}, children }: { facts: AppFacts; slots?: AppSlots; children: ReactNode }) {
	return (
		<FactsContext.Provider value={facts}>
			<SlotsContext.Provider value={slots}>{children}</SlotsContext.Provider>
		</FactsContext.Provider>
	);
}

/** The root layout's providers, shared by both apps. */
export function AppProviders({ facts, slots, children }: { facts: AppFacts; slots?: AppSlots; children: ReactNode }) {
	return (
		<ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
			<AppFactsProvider facts={facts} slots={slots}>{children}</AppFactsProvider>
		</ThemeProvider>
	);
}
