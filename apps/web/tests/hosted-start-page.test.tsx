/**
 * The web app has no home screen: "/" goes to /chat/new. That page must show
 * the home screen's study days (slice L6) and due list (slice L3). The final
 * check found that no page showed them.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { it } from "node:test";
import { HostedAppFacts } from "../components/hosted-app-facts.tsx";
import { useAppFacts } from "@orbitutor/ui/providers";
import { NewSession } from "@orbitutor/ui/components/new-session.tsx";
import { ServerEventsProvider } from "@orbitutor/ui/components/server-events.tsx";
import { renderWithInteractionLayers } from "@orbitutor/ui/testing/interaction-layer-render.tsx";
import { TestRouter } from "@orbitutor/ui/testing/test-router.tsx";

it("turns on the home screen's controls on /chat/new", () => {
	let fact: boolean | undefined;
	const Probe = () => { fact = useAppFacts().newSessionIsHome; return null; };
	// The due list shows only after its read; the study days pill shows at once.
	const html = renderWithInteractionLayers(<HostedAppFacts><TestRouter><ServerEventsProvider><Probe /><NewSession initialConfigured /></ServerEventsProvider></TestRouter></HostedAppFacts>);
	assert.equal(fact, true);
	assert.ok(html.includes('data-testid="study-summary"'));
	assert.ok(html.includes('data-testid="composer"'));
});
