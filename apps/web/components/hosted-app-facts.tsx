"use client";
/**
 * The web app's facts and slots for the shared UI (@orbitutor/ui
 * providers.tsx, packages/server/HOOKS.md "UI facts and slots"): the
 * phone-width sidebar drawer, the bare sign-in page (the chat links to it
 * when the learner is signed out), /chat/new as the start
 * page (with the due list and the study days) and the account menu.
 * The first-run flow is the shared onboarding wizard (slice L7); the web
 * app fills no PhonePairing slot, so the wizard has no phone page. The
 * root layout renders it inside `HostedProvider`. Settings → General has no web slot, so the shared
 * settings hide that section.
 */
import { AppFactsProvider, type AppFacts, type AppSlots } from "@orbitutor/ui/providers";
import { AccountMenu } from "./account-menu";

const HOSTED_FACTS: AppFacts = { sidebarDrawer: true, newSessionIsHome: true, barePaths: ["/sign-in"], signInPath: "/sign-in" };
const HOSTED_SLOTS: AppSlots = { AccountMenu };

export function HostedAppFacts({ children }: { children: React.ReactNode }) {
	return <AppFactsProvider facts={HOSTED_FACTS} slots={HOSTED_SLOTS}>{children}</AppFactsProvider>;
}
