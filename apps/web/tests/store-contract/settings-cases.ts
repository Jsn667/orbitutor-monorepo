/**
 * SettingsStore + the file-access view of the settings record, run against
 * every adapter. The SettingsStore cases moved here from
 * tests/settings-store.test.ts; the file-access cases pin the record-level
 * rules of src/store/settings.ts readFileAccessSettings (absent = unrestricted,
 * malformed = blocked, writes repair into a blocked policy). The fs-only
 * filesystem failure modes (unreadable file, dangling symlinks, the HTTP
 * routes) stay in tests/file-access-settings.test.ts.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { resolveSettings } from "@orbitutor/core/settings-resolution";
import { parseAppearanceSettingsBody, parseCompactionSettingsBody } from "@orbitutor/server/server/settings-body.ts";
import type { SettingsHarness } from "./settings-harness.ts";

const BLOCKED = /File-access configuration.*blocked/;

export function settingsStoreContract(h: SettingsHarness): void {
	const readSettings = () => h.stores().settingsStore.readSettings();
	const writeSettings = (raw: unknown) => h.stores().settingsStore.writeSettings(raw as never);

	describe(`SettingsStore contract (${h.name})`, () => {
		beforeEach(() => h.reset());

		it("persists worker concurrency, drops invalid stored values, and resets to 8 when unset", async () => {
			writeSettings({ version: 1, agent: { workerRequestConcurrency: 29, tools: { research: false } } });
			assert.deepEqual(readSettings()?.agent, { workerRequestConcurrency: 29, tools: { research: false } });
			assert.equal((await h.persistedRecord() as { agent: { workerRequestConcurrency: number } }).agent.workerRequestConcurrency, 29);
			await h.injectRecord({ version: 1, agent: { workerRequestConcurrency: 1.5, tools: { research: false } } });
			assert.deepEqual(readSettings()?.agent, { tools: { research: false } });
			assert.equal(resolveSettings(readSettings()).agent.workerRequestConcurrency, 8);
			writeSettings({ version: 1, agent: { tools: { research: false } } });
			assert.equal("workerRequestConcurrency" in (await h.persistedRecord() as { agent: object }).agent, false);
			assert.equal(resolveSettings(readSettings()).agent.workerRequestConcurrency, 8);
		});

		it("code ligatures persist in either state; omitted and invalid existing settings resolve OFF", async () => {
			assert.equal(resolveSettings(readSettings()).appearance.codeLigatures, false);
			for (const codeLigatures of [true, false]) {
				const parsed = parseAppearanceSettingsBody({ codeLigatures, proseFontSize: 20 });
				assert.ok(parsed.ok);
				writeSettings({ version: 1, appearance: parsed.settings });
				assert.deepEqual(readSettings()?.appearance, { codeLigatures, proseFontSize: 20 });
				assert.equal((await h.persistedRecord() as { appearance: { codeLigatures: boolean } }).appearance.codeLigatures, codeLigatures);
				assert.equal(resolveSettings(readSettings()).appearance.codeLigatures, codeLigatures);
			}
			for (const appearance of [{ proseFontSize: 20 }, { proseFontSize: 20, codeLigatures: "true" }]) {
				await h.injectRecord({ version: 1, appearance });
				assert.deepEqual(readSettings()?.appearance, { proseFontSize: 20 });
				assert.equal(resolveSettings(readSettings()).appearance.codeLigatures, false);
			}
		});

		it("compact session list is off by default and persists either checkbox state", async () => {
			assert.equal(resolveSettings(readSettings()).appearance.compactSessionList, false);
			for (const compactSessionList of [true, false]) {
				const appearance = { compactSessionList, fontFamily: "Georgia" };
				const parsed = parseAppearanceSettingsBody(appearance);
				assert.ok(parsed.ok);
				writeSettings({ version: 1, appearance: parsed.settings });
				assert.deepEqual(readSettings()?.appearance, appearance);
				assert.equal(resolveSettings(readSettings()).appearance.compactSessionList, compactSessionList);
			}
			assert.equal(parseAppearanceSettingsBody({ compactSessionList: "true" }).ok, false);
			await h.injectRecord({ version: 1, appearance: { compactSessionList: "true" } });
			assert.equal(resolveSettings(readSettings()).appearance.compactSessionList, false);
		});

		it("reads null on first boot (no record)", async () => {
			assert.equal(readSettings(), null);
			await h.reload();
			assert.equal(readSettings(), null);
			assert.equal(await h.persistedRecord(), undefined);
		});

		it("write→read round-trips through the sanitizer, also after a reload", async () => {
			const written = writeSettings({ version: 1, graph: { enabled: false }, bogus: { dropped: true } });
			for (const pass of ["live", "reloaded"]) {
				const out = readSettings();
				assert.ok(out, pass);
				assert.deepEqual(out.graph, { enabled: false }, pass);
				assert.deepEqual(out, written, pass);
				await h.reload();
			}
		});

		it("reads are fresh objects: mutating a result never changes the record", () => {
			writeSettings({ version: 1, graph: { enabled: false } });
			const first = readSettings()!;
			first.graph = { enabled: true };
			assert.deepEqual(readSettings()?.graph, { enabled: false });
		});

		it("reasoning estimation defaults off and explicit choices survive parsing, storage, and resolution", () => {
			assert.equal(resolveSettings(null).compaction.includeReasoning, false);
			writeSettings({ version: 1, compaction: { thresholdTokens: 120_000 } });
			assert.equal(resolveSettings(readSettings()).compaction.includeReasoning, false, "older records stay on the original estimator");
			for (const includeReasoning of [true, false]) {
				const parsed = parseCompactionSettingsBody({ thresholdTokens: 120_000, includeReasoning });
				assert.ok(parsed.ok);
				writeSettings({ version: 1, compaction: parsed.settings });
				assert.deepEqual(readSettings()?.compaction, { thresholdTokens: 120_000, includeReasoning });
				assert.equal(resolveSettings(readSettings()).compaction.includeReasoning, includeReasoning);
			}
			writeSettings({ version: 1, compaction: { thresholdTokens: 120_000, includeReasoning: "true" } });
			assert.deepEqual(readSettings()?.compaction, { thresholdTokens: 120_000 }, "invalid values are dropped");
			assert.equal(resolveSettings(readSettings()).compaction.includeReasoning, false);
		});

		it("a stored chat section is IGNORED — the field died with per-session models (owner, 2026-09-28)", async () => {
			// A fossil `chat` section (the old default-settings record) must not
			// resurrect through the sanitizer — the key is simply gone.
			await h.injectRecord({
				version: 1,
				chat: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" },
				graph: { enabled: true },
			});
			const out = readSettings();
			assert.ok(out);
			assert.equal("chat" in out, false, "the chat section never surfaces");
			assert.deepEqual(out.graph, { enabled: true }); // siblings survive
		});

		it("a stored record that is not an object reads as first boot; a non-object write throws", async () => {
			for (const value of [null, [], 5, "text"]) {
				await h.injectRecord(value);
				assert.equal(readSettings(), null, JSON.stringify(value));
			}
			assert.throws(() => writeSettings([]), /must be a JSON object/);
			assert.throws(() => writeSettings(null), /must be a JSON object/);
		});
	});

	describe(`file-access settings (${h.name})`, () => {
		beforeEach(() => h.reset());
		const readFileAccessSettings = () => h.stores().fileAccessSettingsStore.readFileAccessSettings();

		it("absent preferences, or a record without a policy, default OFF", async () => {
			assert.deepEqual(readFileAccessSettings(), { ok: true, settings: { restricted: false, folders: [] } });
			await h.injectRecord({ version: 1, agent: { tools: { pdf: false } } });
			assert.deepEqual(readFileAccessSettings(), { ok: true, settings: { restricted: false, folders: [] } });
			await h.injectRecord({ version: 1, agent: { fileAccess: { folders: ["/study"] } } });
			const legacy = readFileAccessSettings();
			assert.ok(legacy.ok);
			assert.equal(legacy.settings.restricted, false, "a legacy list alone does not turn it ON");
		});

		it("a valid policy reads back as written, also after a reload", async () => {
			writeSettings({ version: 1, agent: { fileAccess: { restricted: true, folders: ["~/Study", "/abs/other"] } } });
			for (const pass of ["live", "reloaded"]) {
				assert.deepEqual(readFileAccessSettings(), { ok: true, settings: { restricted: true, folders: ["~/Study", "/abs/other"] } }, pass);
				await h.reload();
			}
		});

		it("malformed records and policies fail CLOSED with a safe diagnostic", async () => {
			for (const value of [null, [], 5, { agent: null }, { agent: [] }, { agent: { fileAccess: null } }, { agent: { fileAccess: { restricted: "yes", folders: ["/a"] } } }, { agent: { fileAccess: { folders: ["/a", "relative"] } } }]) {
				await h.injectRecord(value);
				const result = readFileAccessSettings();
				assert.equal(result.ok, false, JSON.stringify(value));
				assert.match((result as { error: string }).error, BLOCKED);
			}
		});

		it("readSettings carries a malformed policy as a BLOCKED placeholder, siblings intact", async () => {
			await h.injectRecord({ version: 1, agent: { tools: { pdf: false }, fileAccess: { restricted: true, folders: ["/a", 7] } } });
			assert.deepEqual(readSettings()?.agent?.fileAccess, { restricted: true, folders: [] });
			assert.deepEqual(readSettings()?.agent?.tools, { pdf: false });
		});

		it("an unrelated write cannot launder a malformed policy; an explicit valid policy repairs it", async () => {
			await h.injectRecord({ version: 1, agent: { fileAccess: { restricted: "yes", folders: [] } } });
			writeSettings({ version: 1, appearance: { theme: "catppuccin-latte" } });
			assert.deepEqual(readSettings()?.agent?.fileAccess, { restricted: true, folders: [] });
			assert.deepEqual((await h.persistedRecord() as { agent: unknown }).agent, { fileAccess: { restricted: true, folders: [] } });
			assert.deepEqual(readFileAccessSettings(), { ok: true, settings: { restricted: true, folders: [] } }, "repaired into a valid BLOCKED policy");
			await h.injectRecord(5);
			writeSettings({ version: 1, agent: { fileAccess: { restricted: false, folders: ["/a"] } } });
			assert.deepEqual(readFileAccessSettings(), { ok: true, settings: { restricted: false, folders: ["/a"] } });
		});
	});
}
