import type { Api, Model, Models, SimpleStreamOptions, StreamFunction } from "@earendil-works/pi-ai";
import { NATIVE_SUBSCRIPTIONS } from "@orbitutor/core/contracts/subscriptions";
import type { AdmissionScope, SubscriptionDispatchLifecycle } from "./subscription-request-cycle.ts";

/**
 * Subscription connections (restructure stream C): the ChatGPT plan and the
 * native subscriptions (NATIVE_SUBSCRIPTIONS: Copilot, xAI) as model
 * providers. Which provider ids are subscriptions is the core contract; an
 * app supplies the connections themselves (the desktop: its Electron-owned
 * or web/dev-owned logins, apps/desktop/src/agent/subscription-connections.ts,
 * installed by bootDesktop). Unconfigured, no subscription is connected: no
 * model, no background use, no admission scope.
 *
 * Anchored on globalThis: Next compiles route modules separately.
 */
export interface SubscriptionConnections {
	/** Whether the subscription behind this logical provider id is connected now. */
	connected(provider: string): boolean;
	/** Whether background work may use it (connected and the user allowed it). */
	backgroundAllowed(provider: string): boolean;
	/** Whether an admitted request's scope is still the current connection. */
	scopeCurrent(provider: string, scope: AdmissionScope): boolean;
	/** Subscribe to connection changes; returns the unsubscribe. */
	onChange(listener: () => void): () => void;
	/** Refresh the connected accounts' model catalogs (one provider, or all). */
	refreshModels(provider?: string): Promise<void>;
	/** The connected catalog's model, or undefined. */
	model(provider: string, id: string): Model<Api> | undefined;
	/** Every connected catalog's models. */
	models(): Model<Api>[];
	/** The stream for a model of this provider (`models` is the shared collection). */
	stream(provider: string, models: Models, background: () => boolean, lifecycle?: SubscriptionDispatchLifecycle): StreamFunction<Api, SimpleStreamOptions>;
}

interface State { connections?: SubscriptionConnections; unsubscribe?: () => void; listeners: Set<() => void> }
const KEY = Symbol.for("orbitutor.subscription-connections");
const global = globalThis as typeof globalThis & { [KEY]?: State };
function state(): State {
	return global[KEY] ??= { listeners: new Set() };
}
function notify(): void {
	for (const listener of state().listeners) {
		try { listener(); } catch { /* observer isolation */ }
	}
}

/** Install (or, with undefined, remove) the app's subscription connections. */
export function configureSubscriptionConnections(connections: SubscriptionConnections | undefined): void {
	const current = state();
	current.unsubscribe?.();
	current.connections = connections;
	current.unsubscribe = connections?.onChange(notify);
}

/** True for the logical provider ids that are subscriptions (the core contract). */
export function isSubscriptionProvider(provider: string | undefined): boolean {
	return provider === "chatgpt" || (!!provider && NATIVE_SUBSCRIPTIONS.some((entry) => entry.logicalId === provider));
}
export function subscriptionConnected(provider: string): boolean {
	return isSubscriptionProvider(provider) && (state().connections?.connected(provider) ?? false);
}
/** Ordinary API connections have no subscription background-consent gate. */
export function connectionBackgroundAllowed(provider: string | undefined): boolean {
	if (!provider || !isSubscriptionProvider(provider)) return true;
	return state().connections?.backgroundAllowed(provider) ?? false;
}
export function connectionScopeCurrent(provider: string, scope: AdmissionScope): boolean {
	return isSubscriptionProvider(provider) && (state().connections?.scopeCurrent(provider, scope) ?? false);
}
export function onSubscriptionChange(listener: () => void): () => void {
	const listeners = state().listeners;
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}
export function refreshSubscriptionModels(provider?: string): Promise<void> {
	return state().connections?.refreshModels(provider) ?? Promise.resolve();
}
export function subscriptionModel(provider: string, id: string): Model<Api> | undefined {
	return isSubscriptionProvider(provider) ? state().connections?.model(provider, id) : undefined;
}
export function subscriptionModels(): Model<Api>[] {
	return state().connections?.models() ?? [];
}
export function subscriptionStream(provider: string, models: Models, background: () => boolean, lifecycle?: SubscriptionDispatchLifecycle): StreamFunction<Api, SimpleStreamOptions> {
	const connections = state().connections;
	if (!connections) throw new Error(`${provider} is not connected in this app.`);
	return connections.stream(provider, models, background, lifecycle);
}

// The learner-facing error text of subscription turns (shared: the chat
// handler maps failures with it whatever the app).
const USAGE = "https://chatgpt.com/settings/usage";
export function chatGPTStreamError(message: string): string {
	if (/subscription_sharing_usage_limit_exceeded|quota|429/.test(message)) return `ChatGPT plan usage limit reached. Manage usage at ${USAGE}. No API-key fallback was used.`;
	if (/scope|authorization_context|permission/.test(message)) return "ChatGPT plan permission is missing. Reconnect in Providers and authorize plan use. No API-key fallback was used.";
	if (/expired|invalid_grant|401|invalid_user/.test(message)) return "Your ChatGPT session expired. Reconnect in Providers. No API-key fallback was used.";
	if (/background|Background/.test(message)) return "ChatGPT background use is off in this app. Enable Allow background use for all ChatGPT accounts in Providers to run this work. No API-key fallback was used.";
	if (/eligible|403/.test(message)) return "This ChatGPT account or workspace does not permit this request. Check ChatGPT settings; reconnecting may not change eligibility.";
	if (/cancel|abort|closed|disconnect/i.test(message)) return "ChatGPT request cancelled or connection closed. No API-key fallback was used.";
	if (/catalog|model/.test(message)) return "The selected model is unavailable for this ChatGPT account. Refresh Providers and explicitly choose an available model. No API-key fallback was used.";
	if (/incomplete|terminal|interrupted|stop reason/.test(message)) return "ChatGPT returned an incomplete response. Retry when ready; no API-key fallback was used.";
	return "ChatGPT request failed. Check your connection and ChatGPT usage, then retry. No API-key fallback was used.";
}

export function subscriptionError(provider: string, message: string): string {
	return provider === "chatgpt" ? chatGPTStreamError(message) : nativeSubscriptionError(provider, message);
}

export function nativeSubscriptionError(provider: string, message: string): string {
	const label = NATIVE_SUBSCRIPTIONS.find((p) => p.logicalId === provider)?.label ?? "Subscription";
	const suffix = " No API-key fallback was used.";
	if (/background/i.test(message)) return `${label} background use is off in this app. Enable it in Providers to run this work.${suffix}`;
	if (/quota|429|limit/i.test(message)) return `${label} usage limit reached. Check your provider account and try again later.${suffix}`;
	if (/expired|invalid_grant|401|refresh/i.test(message)) return `${label} authorization could not be refreshed. Retry or reconnect in Providers.${suffix}`;
	if (/cancel|abort|closed|disconnect/i.test(message)) return `${label} request cancelled or connection closed.${suffix}`;
	if (/catalog|model|stale|changed/i.test(message)) return `The selected ${label} model or connection is unavailable. Refresh Providers and explicitly choose an available model.${suffix}`;
	return `${label} request failed. Check the connection, account access and provider limits, then retry.${suffix}`;
}
