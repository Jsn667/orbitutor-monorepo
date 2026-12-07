/** Compatibility surface: ChatGPT keeps its scope/behavior while all subscription
 * connections share the same provider-neutral request-admission state machine. */
export { SubscriptionRequestCycle as ChatGPTRequestCycle } from "@orbitutor/server/agent/subscription-request-cycle.ts";
export type { AdmissionScope, NoDispatchKind, SubscriptionDispatchLifecycle as ChatGPTDispatchLifecycle } from "@orbitutor/server/agent/subscription-request-cycle.ts";
