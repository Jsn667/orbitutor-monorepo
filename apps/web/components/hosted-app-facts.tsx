"use client";
/**
 * The web app's facts and slots for the shared UI (@orbitutor/ui
 * providers.tsx, packages/server/HOOKS.md "UI facts and slots"): the
 * phone-width sidebar drawer, the bare sign-in page, the first-run
 * onboarding and the account menu. The root layout renders it inside
 * `HostedProvider`. Settings → General has no web slot, so the shared
 * settings hide that section.
 */
import { AppFactsProvider, type AppFacts, type AppSlots } from "@orbitutor/ui/providers";
import { AccountMenu } from "./account-menu";
import { HostedOnboarding } from "./onboarding";

const HOSTED_FACTS: AppFacts = { sidebarDrawer: true, barePaths: ["/sign-in"] };
const HOSTED_SLOTS: AppSlots = { Onboarding: HostedOnboarding, AccountMenu };

export function HostedAppFacts({ children }: { children: React.ReactNode }) {
	return <AppFactsProvider facts={HOSTED_FACTS} slots={HOSTED_SLOTS}>{children}</AppFactsProvider>;
}
