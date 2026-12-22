/**
 * The onboarding wizard's saved state (slice L7, docs/practice/PLAN.md 4.10).
 *
 * The wizard has one page for each step. It stores only "done" or "skipped"
 * for each page, in the `onboarding` section of the settings record. Pure:
 * the desktop and the web app run it; the phone wizard (L8) can too.
 */

/** Every page, in the order the wizard shows them. */
export const ONBOARDING_PAGES = ["welcome", "access", "models", "dictation", "phone", "lesson"] as const;
export type OnboardingPageId = (typeof ONBOARDING_PAGES)[number];
export type OnboardingPageStatus = "done" | "skipped";

/** The `onboarding` settings section. */
export interface OnboardingSettings {
	pages?: Partial<Record<OnboardingPageId, OnboardingPageStatus>>;
}

export function isOnboardingPage(value: unknown): value is OnboardingPageId {
	return typeof value === "string" && (ONBOARDING_PAGES as readonly string[]).includes(value);
}

export function isOnboardingStatus(value: unknown): value is OnboardingPageStatus {
	return value === "done" || value === "skipped";
}

/** The pages of one app. Only an app that can pair a phone (the desktop)
 *  shows the phone page. */
export function onboardingPages(app: { phone: boolean }): OnboardingPageId[] {
	return ONBOARDING_PAGES.filter((page) => page !== "phone" || app.phone);
}

function statusOf(section: OnboardingSettings | undefined, page: OnboardingPageId): OnboardingPageStatus | undefined {
	const pages = section?.pages;
	return pages && Object.prototype.hasOwnProperty.call(pages, page) ? pages[page] : undefined;
}

/** Whether the wizard shows by itself at start.
 *  - Nothing saved: only at the first start, that is while the model slots
 *    are not configured. A learner who set up models before the wizard
 *    existed does not see it.
 *  - Something saved: until each page of this app has a status (a restart
 *    in the middle of the wizard resumes it). */
export function onboardingDue(
	section: OnboardingSettings | undefined,
	modelsConfigured: boolean,
	pages: readonly OnboardingPageId[],
): boolean {
	const started = pages.some((page) => statusOf(section, page) !== undefined);
	if (!started) return !modelsConfigured;
	return pages.some((page) => statusOf(section, page) === undefined);
}

/** The page to open: the first page with no status. When each page has
 *  one ("Run setup again"), the first page. */
export function firstOpenPage(section: OnboardingSettings | undefined, pages: readonly OnboardingPageId[]): number {
	const index = pages.findIndex((page) => statusOf(section, page) === undefined);
	return index === -1 ? 0 : index;
}

/** A new section with one page's status set. The input does not change. */
export function withPageStatus(
	section: OnboardingSettings | undefined,
	page: OnboardingPageId,
	status: OnboardingPageStatus,
): OnboardingSettings {
	return { pages: { ...section?.pages, [page]: status } };
}

/** The read side: keep only known pages with a known status. A broken value
 *  becomes an empty section (the wizard then follows onboardingDue). */
export function sanitizeOnboarding(raw: unknown): Required<OnboardingSettings> {
	const out: Partial<Record<OnboardingPageId, OnboardingPageStatus>> = {};
	const pages = raw !== null && typeof raw === "object" && !Array.isArray(raw)
		? (raw as Record<string, unknown>).pages
		: undefined;
	if (pages !== null && typeof pages === "object" && !Array.isArray(pages)) {
		for (const [page, status] of Object.entries(pages)) {
			if (isOnboardingPage(page) && isOnboardingStatus(status)) out[page] = status;
		}
	}
	return { pages: out };
}
