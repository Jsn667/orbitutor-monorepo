/**
 * Where provider keys come from (HOOKS.md, group 2).
 *
 * Default (the desktop): the process environment is a key source. Real env
 * vars win over saved keys, and saved keys are reflected into process.env
 * (the boot fill-gap in keys.ts) so pi-ai and external CLIs read them.
 *
 * An app whose keys belong to signed-in users installs a source that turns
 * the environment off: keys are then read only from the stores
 * (`stores.authStore`, resolved per call), never from or into process.env.
 */
import { hook } from "../lib/hook.ts";

export interface KeySource {
	/** True when the process environment is a key source and saved keys are
	 *  reflected into it. */
	processEnv(): boolean;
}

export const desktopKeySource: KeySource = { processEnv: () => true };

const keySource = hook<KeySource>("key-source", desktopKeySource);

/** Install (or with `undefined` remove) the app's key source. */
export function configureKeySource(source: KeySource | undefined): void {
	keySource.set(source);
}

/** Whether the process environment is a key source (see KeySource). */
export function processEnvKeys(): boolean {
	return keySource.get().processEnv();
}
