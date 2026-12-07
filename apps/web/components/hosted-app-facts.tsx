"use client";
/**
 * The web app's facts and slots for the shared UI (@orbitutor/ui
 * providers.tsx, packages/server/HOOKS.md "UI facts and slots"): the
 * phone-width sidebar drawer, the bare sign-in page, the first-run
 * onboarding and the account menu. The root layout renders it inside
 * `HostedProvider`; on the desktop (`hosted` false) it adds nothing, so the
 * shared UI keeps its defaults.
 */
import { AppFactsProvider, type AppFacts, type AppSlots } from "@orbitutor/ui/providers";
import { AccountMenu } from "./account-menu";
import { HostedOnboarding } from "./onboarding";

const HOSTED_FACTS: AppFacts = { sidebarDrawer: true, barePaths: ["/sign-in"] };
const HOSTED_SLOTS: AppSlots = { Onboarding: HostedOnboarding, AccountMenu };

export function HostedAppFacts({ hosted, children }: { hosted: boolean; children: React.ReactNode }) {
	if (!hosted) return <>{children}</>;
	return <AppFactsProvider facts={HOSTED_FACTS} slots={HOSTED_SLOTS}>{children}</AppFactsProvider>;
}
