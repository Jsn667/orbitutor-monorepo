"use client";
/**
 * The onboarding wizard's page bodies (slice L7, docs/practice/PLAN.md 4.10).
 * Each page reuses the settings components: the Providers section (its model
 * keys and subscriptions groups, or its dictation group), the setup flow's
 * model pickers, and the app's phone pairing control (a slot: the desktop's).
 * No page stores, logs or shows a key: the reused components do, as in
 * Settings (ADR 0001).
 */

import type { OnboardingPageId } from "@orbitutor/core";
import { KeysSection } from "#ui/components/settings/keys-section.tsx";
import { SetupPanel } from "#ui/components/setup-dialog.tsx";
import { LhMark } from "#ui/components/lh-mark.tsx";
import { useAppSlots } from "#ui/providers.tsx";

/** Every user-facing line of the wizard, in one place. */
export const ONBOARDING_COPY = {
	step: (index: number, count: number) => `Step ${index + 1} of ${count}`,
	back: "Back",
	skip: "Skip",
	next: "Next",
	saveFailed: "We could not save this step. Check your connection and try again.",
	welcome: {
		title: "Welcome to OrbiTutor",
		lead: "OrbiTutor teaches you a topic step by step with an AI tutor. This setup connects a model and takes you to your first lesson.",
		later: "You can skip each step. You can change all of it later in Settings.",
	},
	access: {
		title: "Connect a model",
		lead: "Add an API key from a model provider. If a subscription sign-in shows below, you can use it instead.",
		needed: "Add a key or sign in to continue, or skip this step.",
	},
	models: {
		title: "Choose your models",
		lead: "OrbiTutor uses three models: a strong model teaches, a cheap model does the background work, and a vision model reads images.",
		needed: "Save your three models to continue, or skip this step.",
	},
	dictation: {
		title: "Dictation (optional)",
		lead: "Speak your answers instead of typing them. Dictation uses a Deepgram API key.",
	},
	phone: {
		title: "Pair your phone (optional)",
		lead: "Use OrbiTutor on your iPhone. Open Phone Access and scan the code with the OrbiTutor app on your phone.",
	},
	lesson: {
		title: "Start your first lesson",
		lead: "Type a topic that you want to learn. The tutor makes a plan and teaches it step by step.",
		start: "Start your first lesson",
		finish: "Finish setup",
		noAccess: "You have no model access yet. Add a key in Settings, Providers, before your first lesson.",
		noModels: "You have not chosen your models yet. Choose them in Settings, Agent, before your first lesson.",
	},
} as const;

type PageCopy = { title: string; lead: string };
export function pageCopy(page: OnboardingPageId): PageCopy {
	return ONBOARDING_COPY[page];
}

export function OnboardingPageBody({
	page,
	ready,
	access,
	onModelsDone,
}: {
	page: OnboardingPageId;
	/** Whether the model slots are configured (the lesson page's warning). */
	ready: boolean;
	/** Whether a key or a subscription gives model access; undefined while the catalog loads. */
	access: boolean | undefined;
	/** The model pickers saved, or found the slots already saved. */
	onModelsDone: () => void;
}) {
	const { PhonePairing } = useAppSlots();
	switch (page) {
		case "welcome":
			return (
				<div className="flex flex-col items-center gap-4 text-center" data-testid="onboarding-page-welcome">
					<LhMark className="size-12" />
					<p className="text-sm text-muted-foreground">{ONBOARDING_COPY.welcome.later}</p>
				</div>
			);
		case "access":
			return <div data-testid="onboarding-page-access"><KeysSection groups={["models", "subscriptions"]} /></div>;
		case "models":
			return <div data-testid="onboarding-page-models"><SetupPanel onClose={onModelsDone} onDone={onModelsDone} /></div>;
		case "dictation":
			return <div data-testid="onboarding-page-dictation"><KeysSection groups={["dictation"]} /></div>;
		case "phone":
			return <div data-testid="onboarding-page-phone">{PhonePairing && <PhonePairing />}</div>;
		case "lesson":
			return (
				<div data-testid="onboarding-page-lesson">
					{access === false && <p role="alert" data-testid="onboarding-no-access" className="text-sm text-error">{ONBOARDING_COPY.lesson.noAccess}</p>}
					{access === true && !ready && <p role="alert" data-testid="onboarding-no-models" className="text-sm text-error">{ONBOARDING_COPY.lesson.noModels}</p>}
				</div>
			);
	}
}
