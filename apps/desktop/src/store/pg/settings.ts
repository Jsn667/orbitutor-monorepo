/**
 * The user settings record on Postgres: `settings(user_id, record jsonb)`,
 * with the rules of the fs adapter (src/store/settings.ts):
 *  - no row = first boot: readSettings() is null and the file-access policy
 *    is the unrestricted default;
 *  - everything read is sanitized; a malformed stored file-access policy
 *    reads as a blocked placeholder, and readFileAccessSettings() reports it;
 *  - a write is sanitized again, and a write without a file-access preference
 *    over a malformed stored policy is repaired into the blocked policy.
 */
import { sanitizeUserSettings, type UserSettings } from "@orbitutor/core/settings";
import type { FileAccessSettingsResult } from "@orbitutor/core/file-access";
import type { SettingsStore } from "@orbitutor/core/ports";
import type { Stores } from "../../server/hosted/active-stores.ts";
import { fileAccessFromRecord } from "@orbitutor/server/store/settings.ts";
import type { PgAdapterModule } from "./types.ts";

export interface SettingsSnapshot {
	/** The stored record as JSON text, or null when the user has no row. */
	record: string | null;
}

export type SettingsStores = Pick<Stores, "settingsStore" | "fileAccessSettingsStore">;

export const pgSettingsModule: PgAdapterModule<SettingsStores, SettingsSnapshot> = {
	async load(client, userId) {
		const { rows } = await client.query<{ record: string }>("SELECT record::text AS record FROM settings WHERE user_id = $1", [userId]);
		return { record: rows[0]?.record ?? null };
	},

	create(snapshot, ctx) {
		let record = snapshot.record;

		function readFileAccessSettings(): FileAccessSettingsResult {
			if (record === null) return { ok: true, settings: { restricted: false, folders: [] } };
			return fileAccessFromRecord(JSON.parse(record));
		}

		function readSettings(): UserSettings | null {
			if (record === null) return null;
			const parsed: unknown = JSON.parse(record);
			const settings = sanitizeUserSettings(parsed);
			if (!settings) return null;
			if (!fileAccessFromRecord(parsed).ok) {
				settings.agent = { ...settings.agent, fileAccess: { restricted: true, folders: [] } };
			}
			return settings;
		}

		function writeSettings(raw: unknown): UserSettings {
			const settings = sanitizeUserSettings(raw);
			if (!settings) throw new Error("settings record must be a JSON object");
			if (!readFileAccessSettings().ok && settings.agent?.fileAccess === undefined) {
				settings.agent = { ...settings.agent, fileAccess: { restricted: true, folders: [] } };
			}
			const json = JSON.stringify(settings);
			record = json;
			ctx.queue.enqueue(async (client) => {
				await client.query(
					"INSERT INTO settings (user_id, record) VALUES ($1, $2::jsonb) ON CONFLICT (user_id) DO UPDATE SET record = excluded.record",
					[ctx.userId, json],
				);
			});
			return settings;
		}

		const settingsStore: SettingsStore & { writeSettings: typeof writeSettings } = { readSettings, writeSettings };
		return { settingsStore, fileAccessSettingsStore: { readFileAccessSettings } };
	},
};
