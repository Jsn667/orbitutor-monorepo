/**
 * Hosted plugin runtimes (WS5/WS6), installed in the server package by
 * hooks.ts (`configurePluginScope`, packages/server/HOOKS.md): one runtime
 * per loaded user over that user's scratch directory on this machine
 * (user-data.ts), so no plugin state, enablement or data is shared between
 * users. Core plugin data lives at `<scratch>/plugins/<pluginId>/`
 * (scratch.ts mirrors it to R2), the community package directory is
 * `<scratch>/community` and plugins-state.json sits at
 * `<scratch>/plugins-state.json`. Each runtime receives only its user's
 * events, and plugin data is mirrored to R2 after every backend call
 * (awaited) and after background plugin work changes state (not awaited).
 */
import path from "node:path";
import type { PluginScope } from "@orbitutor/server/server/plugin-scope.ts";
import { ensureHostedEventScope } from "./event-scope.ts";
import { isHosted } from "./mode.ts";
import { pluginDataRoot, syncPluginData } from "./scratch.ts";
import { requireUser } from "./user-context.ts";
import { getLoadedUserData } from "./user-data.ts";

export const hostedPluginScope: PluginScope = {
	scoped: isHosted,
	current() {
		const { userId } = requireUser();
		ensureHostedEventScope(); // the runtime's subscriptions filter on the stamp
		let scratch: string | undefined;
		const scratchDir = () => (scratch ??= getLoadedUserData(userId).scratchDir);
		return {
			id: userId,
			paths() {
				const dir = scratchDir();
				return {
					directory: path.join(/* turbopackIgnore: true */ dir, "community"),
					dataDirectory: pluginDataRoot(dir),
					learningDirectory: dir,
				};
			},
			async syncAfterCall() {
				await syncPluginData(userId, { scratchDir: getLoadedUserData(userId).scratchDir });
			},
			syncInBackground() {
				if (scratch === undefined) return;
				void syncPluginData(userId, { scratchDir: scratch }).catch((error: unknown) => console.error("[plugins] syncing plugin data failed:", error));
			},
		};
	},
};
