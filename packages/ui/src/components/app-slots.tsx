"use client";
import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import type { NativeSubscriptionProviderId } from "@orbitutor/core";

/**
 * App-supplied UI in the shared screens (restructure stream C): components
 * only one app has, rendered where the shared UI leaves a slot. The desktop
 * fills them (apps/desktop/components/desktop-slots.tsx: the ChatGPT and
 * subscription sign-in, the Claude Code status, the update settings); an app
 * that provides none renders without them. Wrap the layout's tree in
 * AppSlotsProvider; read with useAppSlots().
 */
export interface AppSlots {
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

const Context = createContext<AppSlots>({});

export function AppSlotsProvider({ slots, children }: { slots: AppSlots; children: ReactNode }) {
	return <Context.Provider value={slots}>{children}</Context.Provider>;
}

export function useAppSlots(): AppSlots {
	return useContext(Context);
}

/** The app's SubscriptionBackgroundAccess slot, or nothing. */
export function SubscriptionBackgroundAccess(props: { provider: string | undefined }) {
	const { SubscriptionBackgroundAccess: Slot } = useAppSlots();
	return Slot ? <Slot {...props} /> : null;
}
