/**
 * The strict PUT parser of the `onboarding` settings section (slice L7). Kept
 * apart from settings-body.ts, which is at its size limit; SETTINGS_SECTIONS
 * maps the section to it there.
 */

import { isOnboardingPage, isOnboardingStatus, ONBOARDING_PAGES, type OnboardingPageId, type OnboardingPageStatus, type OnboardingSettings } from "@orbitutor/core/onboarding";

type Result = { ok: true; settings: Required<OnboardingSettings> } | { ok: false; error: string };

const asRecord = (body: unknown): Record<string, unknown> | null =>
	body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;

/** onboarding: { pages: { <page>: "done" | "skipped" } }, replace-whole
 *  (slice L7). Strict: an unknown page or status is a 400. */
export function parseOnboardingSettingsBody(body: unknown): Result {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	if (raw.pages === undefined) return { ok: true, settings: { pages: {} } };
	const pages = asRecord(raw.pages);
	if (!pages) return { ok: false, error: "pages must be a { page: status } map" };
	const out: Partial<Record<OnboardingPageId, OnboardingPageStatus>> = {};
	for (const [page, status] of Object.entries(pages)) {
		if (!isOnboardingPage(page)) return { ok: false, error: `unknown onboarding page "${page}" (known: ${ONBOARDING_PAGES.join(", ")})` };
		if (!isOnboardingStatus(status)) return { ok: false, error: `the status of ${page} must be done or skipped` };
		out[page] = status;
	}
	return { ok: true, settings: { pages: out } };
}

