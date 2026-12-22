/**
 * The onboarding wizard's saved state (slice L7, docs/practice/PLAN.md 4.10):
 * the pure rules in @orbitutor/core/onboarding and the strict PUT parser for
 * the `onboarding` settings section. The wizard stores only "done" or
 * "skipped" for each page.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	ONBOARDING_PAGES,
	firstOpenPage,
	onboardingDue,
	onboardingPages,
	sanitizeOnboarding,
	withPageStatus,
} from "@orbitutor/core/onboarding";
import { sanitizeUserSettings } from "@orbitutor/core/settings";
import { SETTINGS_SECTIONS } from "../src/server/settings-body.ts";
import { parseOnboardingSettingsBody } from "../src/server/onboarding-body.ts";

describe("onboardingPages", () => {
	it("lists the desktop pages in order, with the phone page", () => {
		assert.deepEqual(onboardingPages({ phone: true }), ["welcome", "access", "models", "dictation", "phone", "lesson"]);
	});
	it("leaves out the phone page when the app cannot pair a phone (the web app)", () => {
		assert.deepEqual(onboardingPages({ phone: false }), ["welcome", "access", "models", "dictation", "lesson"]);
	});
	it("ONBOARDING_PAGES is the full list", () => {
		assert.deepEqual([...ONBOARDING_PAGES], onboardingPages({ phone: true }));
	});
});

describe("onboardingDue", () => {
	const pages = onboardingPages({ phone: false });
	it("shows at the first start: nothing saved and no model slots", () => {
		assert.equal(onboardingDue(undefined, false, pages), true);
		assert.equal(onboardingDue({}, false, pages), true);
		assert.equal(onboardingDue({ pages: {} }, false, pages), true);
	});
	it("does not show for a learner who set up models before the wizard existed", () => {
		assert.equal(onboardingDue(undefined, true, pages), false);
	});
	it("shows again after a restart in the middle of the wizard", () => {
		assert.equal(onboardingDue({ pages: { welcome: "done", access: "done" } }, true, pages), true);
	});
	it("does not show when each page is done or skipped", () => {
		const all = Object.fromEntries(pages.map((p, i) => [p, i % 2 ? "skipped" : "done"]));
		assert.equal(onboardingDue({ pages: all }, false, pages), false);
	});
	it("a status for a page that this app does not show does not count", () => {
		assert.equal(onboardingDue({ pages: { phone: "done" } }, false, pages), true);
	});
});

describe("firstOpenPage", () => {
	const pages = onboardingPages({ phone: true });
	it("is 0 with nothing saved", () => {
		assert.equal(firstOpenPage(undefined, pages), 0);
	});
	it("is the first page with no status", () => {
		assert.equal(firstOpenPage({ pages: { welcome: "done", access: "skipped", dictation: "done" } }, pages), 2);
	});
	it("is 0 when every page has a status (Run setup again)", () => {
		const all = Object.fromEntries(pages.map((p) => [p, "done"]));
		assert.equal(firstOpenPage({ pages: all }, pages), 0);
	});
});

describe("withPageStatus", () => {
	it("adds one status and keeps the others, without changing the input", () => {
		const before = { pages: { welcome: "done" as const } };
		const after = withPageStatus(before, "access", "skipped");
		assert.deepEqual(after, { pages: { welcome: "done", access: "skipped" } });
		assert.deepEqual(before, { pages: { welcome: "done" } });
	});
	it("replaces an old status", () => {
		assert.deepEqual(withPageStatus({ pages: { access: "skipped" } }, "access", "done"), { pages: { access: "done" } });
	});
	it("starts from nothing", () => {
		assert.deepEqual(withPageStatus(undefined, "welcome", "done"), { pages: { welcome: "done" } });
	});
});

describe("sanitizeOnboarding", () => {
	it("keeps only known pages with done or skipped", () => {
		assert.deepEqual(
			sanitizeOnboarding({ pages: { welcome: "done", access: "skipped", models: "maybe", nope: "done", lesson: 1 } }),
			{ pages: { welcome: "done", access: "skipped" } },
		);
	});
	it("turns a broken value into an empty section", () => {
		for (const bad of [null, "x", [], 3, { pages: "x" }, { pages: [] }, { pages: null }]) {
			assert.deepEqual(sanitizeOnboarding(bad), { pages: {} });
		}
	});
	it("does not let a page id named like an object key through", () => {
		const out = sanitizeOnboarding(JSON.parse('{"pages":{"__proto__":"done","constructor":"done"}}'));
		assert.deepEqual(out, { pages: {} });
		assert.equal(Object.getPrototypeOf(out.pages), Object.prototype);
	});
	it("runs inside sanitizeUserSettings", () => {
		const record = sanitizeUserSettings({ version: 1, onboarding: { pages: { welcome: "done", x: "done" } } });
		assert.deepEqual(record?.onboarding, { pages: { welcome: "done" } });
	});
});

describe("parseOnboardingSettingsBody", () => {
	it("is the parser of the onboarding section", () => {
		assert.equal(SETTINGS_SECTIONS.onboarding, parseOnboardingSettingsBody);
	});
	it("accepts the whole section, replace-whole", () => {
		const r = parseOnboardingSettingsBody({ pages: { welcome: "done", phone: "skipped" } });
		assert.ok(r.ok);
		assert.deepEqual(r.settings, { pages: { welcome: "done", phone: "skipped" } });
		const empty = parseOnboardingSettingsBody({});
		assert.ok(empty.ok);
		assert.deepEqual(empty.settings, { pages: {} });
	});
	it("rejects a body that is not an object", () => {
		for (const bad of [null, "x", [], 1]) assert.equal(parseOnboardingSettingsBody(bad).ok, false);
	});
	it("rejects pages that is not an object", () => {
		for (const bad of ["x", [], 1, null]) assert.equal(parseOnboardingSettingsBody({ pages: bad }).ok, false);
	});
	it("each rejection carries a message for the 400 (tester)", () => {
		for (const bad of [null, [], { pages: "x" }, { pages: [] }, { pages: { tour: "done" } }, { pages: { welcome: "seen" } }]) {
			const r = parseOnboardingSettingsBody(bad);
			assert.equal(r.ok, false);
			if (!r.ok) assert.ok(r.error.trim().length > 0, `a message for ${JSON.stringify(bad)}`);
		}
	});
	it("rejects an unknown page and a status other than done or skipped", () => {
		const unknown = parseOnboardingSettingsBody({ pages: { tour: "done" } });
		assert.equal(unknown.ok, false);
		if (!unknown.ok) assert.match(unknown.error, /tour/);
		const status = parseOnboardingSettingsBody({ pages: { welcome: "seen" } });
		assert.equal(status.ok, false);
		if (!status.ok) assert.match(status.error, /done or skipped/);
	});
});
