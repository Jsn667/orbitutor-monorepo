"use client";
/**
 * Capability gating, client side (WS7). The app's root layout reads its
 * capability table once per request and passes it here as a prop: no extra
 * request, and the first server-rendered frame already hides what the app
 * does not offer.
 *
 * The default (no provider) is the desktop: every capability on, so the
 * desktop and every existing render test behave exactly as before.
 * tests/hosted-capabilities.test.ts keeps CAPABILITY_IDS equal to the
 * server table.
 */
import { createContext, useContext } from "react";

export type CapabilityState = "on" | "off" | "coming-soon";
export const CAPABILITY_IDS = [
	"claudeCode",
	"chatgptSubscription",
	"copilotSubscription",
	"xaiSubscription",
	"communityPlugins",
	"phoneGateway",
	"autoUpdate",
	"corePlugins",
	"customEndpoint",
	"demoBrowserChecks",
	"dictation",
	"trash",
] as const;
export type CapabilityId = (typeof CAPABILITY_IDS)[number];
export type Capabilities = Record<CapabilityId, CapabilityState>;

export const ALL_CAPABILITIES_ON: Capabilities = Object.freeze(
	Object.fromEntries(CAPABILITY_IDS.map((id) => [id, "on"])) as Capabilities,
);

const Context = createContext<Capabilities>(ALL_CAPABILITIES_ON);

export function CapabilitiesProvider({ capabilities, children }: { capabilities: Capabilities; children: React.ReactNode }) {
	return <Context.Provider value={capabilities}>{children}</Context.Provider>;
}

export function useCapabilities(): Capabilities {
	return useContext(Context);
}

/** Any subscription sign-in can run here (its controls and bridges mount). */
export function subscriptionsAvailable(capabilities: Capabilities): boolean {
	return capabilities.chatgptSubscription === "on" || capabilities.copilotSubscription === "on" || capabilities.xaiSubscription === "on";
}
