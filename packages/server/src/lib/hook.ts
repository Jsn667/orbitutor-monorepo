/**
 * The storage behind every `configure…` hook of this package (HOOKS.md).
 *
 * A hook holds one implementation that an app installs at boot; until then
 * (and after `set(undefined)`) the package's own default runs, which is the
 * desktop's behaviour. Slots live on globalThis under a `Symbol.for` key:
 * Next compiles instrumentation, proxy and every route module separately,
 * so a module-level variable would not reach the copies the app did not
 * configure.
 */
export interface Hook<T> {
	/** The installed implementation, else the default. */
	get(): T;
	/** Whether an app installed an implementation. */
	installed(): boolean;
	/** Install `value`, or restore the default with `undefined`. */
	set(value: T | undefined): void;
}

export function hook<T>(name: string, fallback: T): Hook<T> {
	const key = Symbol.for(`orbitutor.server.hook.${name}`);
	const slot = globalThis as unknown as Record<symbol, T | undefined>;
	return {
		get: () => slot[key] ?? fallback,
		installed: () => slot[key] !== undefined,
		set: (value) => {
			slot[key] = value;
		},
	};
}
