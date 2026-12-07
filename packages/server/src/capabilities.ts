/**
 * Product capability gates (HOOKS.md, group 8): the entry functions of a
 * feature an app may leave out (for example the Claude Code CLI, community
 * plugins from disk, subscription sign-ins, demo browser checks) ask here
 * first — defence in depth behind the app's own route and UI gating.
 *
 * Default (the desktop): every capability is on and nothing is refused.
 * Ids are the app's capability names (`claudeCode`, `communityPlugins`, …,
 * the same keys as the UI's `Capabilities` prop).
 */
import { hook } from "./lib/hook.ts";

export interface CapabilityGate {
	/** Whether capability `id` is on. */
	isOn(id: string): boolean;
	/** The error an entry function throws when `id` is off. */
	refusal(id: string): Error;
}

export const allCapabilitiesOn: CapabilityGate = {
	isOn: () => true,
	refusal: (id) => new Error(`${id} is not available.`),
};

const gate = hook<CapabilityGate>("capability-gate", allCapabilitiesOn);

/** Install (or with `undefined` remove) the app's capability gate. */
export function configureCapabilityGate(value: CapabilityGate | undefined): void {
	gate.set(value);
}

/** Whether capability `id` is on (default: always). */
export function capabilityOn(id: string): boolean {
	return gate.get().isOn(id);
}

/** Entry-function guard: throws the gate's refusal when `id` is off. */
export function assertCapability(id: string): void {
	const current = gate.get();
	if (!current.isOn(id)) throw current.refusal(id);
}
