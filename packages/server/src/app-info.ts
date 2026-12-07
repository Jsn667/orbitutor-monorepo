/**
 * The product identity of the app that serves this package (restructure
 * stream C): its version and homepage. Each app passes its own values at boot
 * (apps/desktop: its package.json, in src/server/boot.ts); this package never
 * reads an app's files. The model identity (user agent, attribution) and the
 * plugin host's version check read it.
 *
 * Anchored on globalThis: Next compiles route modules and instrumentation
 * separately, and every copy must see the one configured value.
 */
export interface AppInfo {
	/** The product version (semver), e.g. "0.9.0". */
	version: string;
	/** The product homepage URL. */
	homepage: string;
}

const KEY = Symbol.for("orbitutor.app-info");
const global = globalThis as typeof globalThis & { [KEY]?: Readonly<AppInfo> };

/** Set the app's identity. Call once at boot, before any model or plugin use. */
export function configureAppInfo(info: AppInfo): void {
	global[KEY] = Object.freeze({ version: info.version, homepage: info.homepage });
}

/** The configured identity. Throws when the app has not configured it. */
export function appInfo(): Readonly<AppInfo> {
	const info = global[KEY];
	if (!info) throw new Error("App info is not configured: the app must call configureAppInfo() at boot.");
	return info;
}
