"use client";
import { NATIVE_SUBSCRIPTIONS, type NativeSubscriptionProviderId } from "@orbitutor/core";
import { useCapabilities, type CapabilityId } from "#ui/components/capabilities.tsx";
import { useAppSlots } from "#ui/providers.tsx";

// The Subscriptions group's rows (Providers, setup). The sign-in controls are
// the app's (AppSlots in providers.tsx: the desktop's ChatGPT and native
// subscription UI); the capabilities decide which rows exist here.

/** Each native connection's hosted capability (WS7). */
const NATIVE_CAPABILITY: Record<NativeSubscriptionProviderId, CapabilityId> = { "github-copilot": "copilotSubscription", xai: "xaiSubscription" };
export const COMING_SOON = "Coming soon";
/** A subscription the web app will offer later: a label and a status, no control. */
function ComingSoonConnection({ label, labelClassName, testid }: { label: string; labelClassName?: string; testid: string }) {
	return <div className="flex flex-wrap items-center gap-3" data-testid={testid}>
		<span className={labelClassName ?? "font-ui text-xs text-foreground"}>{label}</span>
		<span className="text-xs text-muted-foreground" data-testid={`${testid}-status`}>{COMING_SOON}</span>
	</div>;
}
export function SubscriptionConnections({ setup = false }: { setup?: boolean }) {
	// Providers uses ordinary settings-label typography. The setup surface
	// keeps its existing compact labels; dialogs and actions are untouched.
	const labelClassName = setup ? undefined : "font-prose text-(length:--lh-prose-size) text-foreground";
	const capabilities = useCapabilities();
	// Hosted (WS7): ChatGPT shows "Coming soon"; out-of-scope providers are absent.
	const { ChatGPTConnection, NativeSubscriptionConnection } = useAppSlots();
	const chatgpt = capabilities.chatgptSubscription === "on" ? ChatGPTConnection && <ChatGPTConnection setup={setup} labelClassName={labelClassName} />
		: capabilities.chatgptSubscription === "coming-soon" ? <ComingSoonConnection label="ChatGPT" labelClassName={labelClassName} testid="chatgpt-coming-soon" /> : null;
	return <div className="space-y-3" data-testid="subscription-connections">{chatgpt}{NativeSubscriptionConnection && NATIVE_SUBSCRIPTIONS.filter((p) => capabilities[NATIVE_CAPABILITY[p.providerId]] === "on").map((p) => <NativeSubscriptionConnection key={p.providerId} providerId={p.providerId} labelClassName={labelClassName} />)}</div>;
}
/** Whether the Subscriptions group has any row in this mode. */
export function useSubscriptionRowsVisible(): boolean {
	const capabilities = useCapabilities();
	return capabilities.chatgptSubscription !== "off" || Object.values(NATIVE_CAPABILITY).some((id) => capabilities[id] === "on");
}

/** The app's SubscriptionBackgroundAccess slot (under a background model slot), or nothing. */
export function SubscriptionBackgroundAccess(props: { provider: string | undefined }) {
	const { SubscriptionBackgroundAccess: Slot } = useAppSlots();
	return Slot ? <Slot {...props} /> : null;
}
