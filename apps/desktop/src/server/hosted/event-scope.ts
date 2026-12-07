/**
 * Event scoping for hosted mode (web app WS5). The core bus
 * (@orbitutor/core/events) stamps each emission with the resolver's scope;
 * here the scope is the emitting request's user. Per-user subscribers
 * (GET /api/events, each user's plugin runtime) accept only their own user's
 * events, and unscoped events reach no hosted client (fail closed) unless
 * the event type is listed in MACHINE_WIDE_EVENTS.
 *
 * The desktop never installs the resolver, so its events carry no scope.
 */
import { configureEventScope, type EventMeta, type ServerEvent, type ServerEventType } from "@orbitutor/core/events";
import { isHosted } from "./mode.ts";
import { currentUser } from "./user-context.ts";

/** Event types a hosted client may receive WITHOUT a scope: user-free,
 * machine-wide notifications. Empty: every type in the vocabulary concerns a
 * user's chats, jobs, graph, plugins or connections, so an unscoped one (an
 * emission outside any user context) is never delivered. Add a type here
 * only if it carries nothing about any user. */
export const MACHINE_WIDE_EVENTS: ReadonlySet<ServerEventType> = new Set<ServerEventType>();

const resolveUserScope = () => (isHosted() ? currentUser()?.userId : undefined);

/** Install the user resolver on the core bus (idempotent). Every hosted
 * subscriber calls it before attaching, so no subscriber can miss a stamp;
 * the boot path may call it earlier. */
export function ensureHostedEventScope(): void {
	configureEventScope(resolveUserScope);
}

/** Whether a hosted subscriber of `userId` may receive this event. */
export function deliverableTo(userId: string, event: ServerEvent, meta: EventMeta): boolean {
	if (meta.scope !== undefined) return meta.scope === userId;
	return MACHINE_WIDE_EVENTS.has(event.type);
}
