/**
 * The folders of the app that serves this package (restructure D2): each app
 * passes its own at boot, before any module that reads them loads
 * (`config.ts` computes its data paths at import). This package never names
 * an app's folder.
 *
 *  - apps/desktop (`installDesktopBasics`): its own folder, `<app>/data` and
 *    `<app>/auth.json`, the values before the shared code moved;
 *  - apps/web (`installHostedHooks`): its own folder, likewise.
 *
 * `LH_DATA_DIR` and `LH_AUTH_FILE` still win when set (config.ts). A process
 * that loads the package without the app's boot (Next's build workers
 * collecting page data run no instrumentation) gets config.ts's fallback:
 * the working directory, which Next sets to the app's folder.
 *
 * Anchored on globalThis: Next compiles route modules and instrumentation
 * separately, and every copy must see the one configured value.
 */
export interface AppPaths {
	/** The app's folder. The desktop's dev browser helper starts the
	 *  Electron app in it (agent/subagents/headless.ts). */
	appRoot: string;
	/** Mutable records (chats, graph, settings, caches) when LH_DATA_DIR is unset. */
	dataDir: string;
	/** The key file (auth.json) when LH_AUTH_FILE is unset. */
	authFile: string;
}

const KEY = Symbol.for("orbitutor.app-paths");
const global = globalThis as typeof globalThis & { [KEY]?: Readonly<AppPaths> };

/** Set the app's folders. Call once at boot, before config.ts loads. */
export function configureAppPaths(paths: AppPaths): void {
	global[KEY] = Object.freeze({ appRoot: paths.appRoot, dataDir: paths.dataDir, authFile: paths.authFile });
}

/** The configured folders, or undefined when the app has not configured
 * them (config.ts falls back for processes that load the package without the
 * app's boot, such as Next's build workers). */
export function configuredAppPaths(): Readonly<AppPaths> | undefined {
	return global[KEY];
}

/** The configured folders. Throws when the app has not configured them. */
export function appPaths(): Readonly<AppPaths> {
	const paths = global[KEY];
	if (!paths) throw new Error("App paths are not configured: the app must call configureAppPaths() at boot.");
	return paths;
}
