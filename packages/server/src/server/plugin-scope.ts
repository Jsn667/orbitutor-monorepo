/**
 * Per-scope plugin runtimes (HOOKS.md, group 7).
 *
 * Default (the desktop): one process-wide runtime over the data directory;
 * its plugins receive every event; nothing runs after plugin calls.
 *
 * An app serving several users installs a scope: each user gets their own
 * runtime with their own directories, receives only the events stamped with
 * their scope id (`configureEventScope` in @orbitutor/core/events), and the
 * app may mirror plugin data after each backend call or background change.
 */
import { hook } from "../lib/hook.ts";

/** Where one plugin runtime keeps its state. */
export interface PluginPaths {
	/** Community packages; plugins-state.json sits beside it. */
	directory: string;
	/** Core plugin data. */
	dataDirectory: string;
	/** The learning-data facade's directory. */
	learningDirectory: string;
}

/** The runtime of the current scope. */
export interface PluginScopeInstance {
	/** The runtime's key, and the event scope its plugins receive. */
	id: string;
	/** The runtime's directories (read when its runtime is created and when
	 *  job recovery reads a task record). */
	paths(): PluginPaths;
	/** Awaited after every plugin backend call (operations, enable, refresh,
	 *  document conversion) and plugin tool call, before its result returns. */
	syncAfterCall(): Promise<void>;
	/** Called (not awaited) when background plugin work (agents, workers)
	 *  changes state. */
	syncInBackground(): void;
}

export interface PluginScope {
	/** Whether runtimes are per scope right now. A scoped catalog also omits
	 *  the machine's plugin directory, and graph metadata is read from the
	 *  stores instead of the data directory. */
	scoped(): boolean;
	/** The current scope's runtime (called only while scoped; may throw:
	 *  no request context). */
	current(): PluginScopeInstance;
}

export const desktopPluginScope: PluginScope = {
	scoped: () => false,
	current: () => {
		throw new Error("Plugin runtimes are not scoped");
	},
};

const scope = hook<PluginScope>("plugin-scope", desktopPluginScope);

/** Install (or with `undefined` remove) the app's plugin scope. */
export function configurePluginScope(value: PluginScope | undefined): void {
	scope.set(value);
}

/** The installed plugin scope (see PluginScope). */
export function pluginScope(): PluginScope {
	return scope.get();
}
