import React from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SubscriptionConnections } from "@orbitutor/ui/components/settings/subscription-connections.tsx";
import { DesktopSlots } from "../components/desktop-slots.tsx";

// The desktop's subscription rows in the shared Subscriptions group (moved
// from @orbitutor/ui's render-settings test, restructure stream C).
void React;
describe("Providers settings-label typography (desktop rows)", () => {
	it("only Providers subscription labels use sans; setup labels retain their compact mono styling", () => {
		const settings = renderToStaticMarkup(<DesktopSlots><SubscriptionConnections /></DesktopSlots>);
		const setup = renderToStaticMarkup(<DesktopSlots><SubscriptionConnections setup /></DesktopSlots>);
		for (const label of ["ChatGPT", "GitHub Copilot", "Grok"]) {
			assert.ok(settings.includes(`<span class="font-prose text-(length:--lh-prose-size) text-foreground">${label}</span>`), `${label}: settings sans label`);
			assert.ok(setup.includes(`<span class="font-ui text-xs text-foreground">${label}</span>`), `${label}: unchanged setup label`);
		}
		assert.equal((settings.match(/>Connect<\/button>/g) ?? []).length, 3);
		assert.equal((setup.match(/>Connect<\/button>/g) ?? []).length, 3);
	});
});
