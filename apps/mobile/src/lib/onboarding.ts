/**
 * The phone's onboarding wizard record (slice L8, D-029).
 *
 * The wizard stores only "done" or "skipped" for each page. At the first
 * start the phone is not paired, so the record stays on this phone (the
 * Keychain, as the feature flags and the dictation choice). It does not go
 * into the settings record, which syncs to the computer: the desktop has its
 * own wizard and its own statuses. The rules come from @orbitutor/core.
 */
import {
	onboardingDue,
	sanitizeOnboarding,
	withPageStatus,
	type OnboardingPageId,
	type OnboardingPageStatus,
	type OnboardingSettings,
} from "./shared";
import { userMessage } from "./user-error";

/** The phone's pages, in order. "phone" is the pairing of this phone with a
 *  computer: the same page id as the desktop's "Pair your phone". */
export const PHONE_ONBOARDING_PAGES = [
	"welcome",
	"phone",
	"dictation",
	"lesson",
] as const satisfies readonly OnboardingPageId[];
export type PhoneOnboardingPage = (typeof PHONE_ONBOARDING_PAGES)[number];

export const ONBOARDING_SAVE_FAILED = userMessage("The phone could not save this step. Try again.");

export interface OnboardingStorage {
	read(): Promise<string | null>;
	write(value: string): Promise<void>;
}

export interface OnboardingSnapshot {
	/** False until the record is read. */
	loaded: boolean;
	/** The record could not be read: the wizard does not show by itself. */
	failed: boolean;
	section: Required<OnboardingSettings>;
}

const RECORD_VERSION = 1;

function parse(raw: string | null): Required<OnboardingSettings> {
	if (raw === null) return { pages: {} };
	try {
		const record = JSON.parse(raw) as { v?: unknown } | null;
		if (record?.v !== RECORD_VERSION) return { pages: {} };
		return sanitizeOnboarding(record);
	} catch {
		return { pages: {} };
	}
}

export function createOnboardingStore(storage: OnboardingStorage) {
	let snapshot: OnboardingSnapshot = { loaded: false, failed: false, section: { pages: {} } };
	const listeners = new Set<() => void>();
	function publish(next: OnboardingSnapshot) {
		snapshot = next;
		for (const l of listeners) l();
	}
	return {
		getSnapshot: () => snapshot,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		async load() {
			try {
				publish({ loaded: true, failed: false, section: parse(await storage.read()) });
			} catch (e) {
				console.warn("the onboarding record was not read", e);
				publish({ loaded: true, failed: true, section: { pages: {} } });
			}
		},
		/** Saves first, then shows the new status. False when the save failed. */
		async setPage(page: PhoneOnboardingPage, status: OnboardingPageStatus): Promise<boolean> {
			const section = sanitizeOnboarding(withPageStatus(snapshot.section, page, status));
			try {
				await storage.write(JSON.stringify({ v: RECORD_VERSION, ...section }));
			} catch (e) {
				console.warn("the onboarding step was not saved", e);
				return false;
			}
			publish({ ...snapshot, section });
			return true;
		},
	};
}

export type OnboardingStore = ReturnType<typeof createOnboardingStore>;

/**
 * Whether the wizard shows by itself. `setUp`: the phone is paired, or the
 * learner chose where lessons run. A phone that was set up before the wizard
 * existed does not see it; a started wizard shows until each page has a status.
 */
export function phoneOnboardingDue(snapshot: OnboardingSnapshot, { setUp }: { setUp: boolean }) {
	if (!snapshot.loaded || snapshot.failed) return false;
	return onboardingDue(snapshot.section, setUp, PHONE_ONBOARDING_PAGES);
}
