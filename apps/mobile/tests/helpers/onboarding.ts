/**
 * The phone's onboarding record (slice L8) with each page done. Tests of the
 * screens after the wizard (the first screen, the pairing) put it in the
 * Keychain mock, so the wizard does not show first.
 */
export const ONBOARDING_KEY = "lh.onboarding.v1";
export const ONBOARDING_FINISHED = JSON.stringify({
	v: 1,
	pages: { welcome: "done", phone: "done", dictation: "done", lesson: "done" },
});
