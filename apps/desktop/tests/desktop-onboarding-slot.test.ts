/**
 * The onboarding wizard's phone page (slice L7): the desktop fills the
 * PhonePairing slot with its Phone Access control, so its wizard has a phone
 * page. The web app fills no such slot (apps/web/tests/hosted-onboarding-wizard).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { onboardingPages } from "@orbitutor/core";
import { DESKTOP_SLOTS } from "../components/desktop-slots.tsx";
import { PhoneSettings } from "../components/settings/phone-settings.tsx";

test("the desktop pairs the phone from the wizard with its Phone Access control", () => {
	assert.equal(DESKTOP_SLOTS.PhonePairing, PhoneSettings);
	assert.deepEqual(onboardingPages({ phone: !!DESKTOP_SLOTS.PhonePairing }), ["welcome", "access", "models", "dictation", "phone", "lesson"]);
});
