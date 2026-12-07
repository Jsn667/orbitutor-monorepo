/**
 * The settings family's contract harness: what the adapter-parameterized
 * cases (settings-cases.ts, theme-cases.ts, prompt-cases.ts) need from an
 * adapter. tests/store-contract-settings.test.ts builds one over the fs
 * adapters and one over the Postgres adapters.
 */
import type { Stores } from "../../src/server/hosted/active-stores.ts";

export type SettingsFamilyStores = Pick<Stores, "settingsStore" | "fileAccessSettingsStore" | "themeStore" | "promptOverrideStore">;

export interface SettingsHarness {
	name: "fs" | "pg";
	/** Start with no settings, themes or overrides (fs: empty data dir; pg: a new user). */
	reset(): Promise<void>;
	/** The stores to call now (pg: replaced by reload()). */
	stores(): SettingsFamilyStores;
	/** Make everything written so far durable and read it back as a fresh
	 * load would (fs: nothing to do; pg: flush, then load again). */
	reload(): Promise<void>;
	/** Persist a raw settings record (any JSON value), bypassing the store, then reload. */
	injectRecord(value: unknown): Promise<void>;
	/** The persisted settings record, parsed (undefined when there is none). */
	persistedRecord(): Promise<unknown>;
	/** Persist a raw theme file (any JSON value) under an id, then reload. */
	injectTheme(id: string, value: unknown): Promise<void>;
}
