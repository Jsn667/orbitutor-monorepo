import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
// The Claude Code CLI provider in the shared model catalog: registered by the
// desktop's boot (src/server/boot.ts, loaded by the test setup). Split from
// @orbitutor/server's model-catalog test when the provider moved back here.
const testData = fs.mkdtempSync(path.join(os.tmpdir(), "lh-cli-catalog-data-"));
process.env.LH_DATA_DIR = testData;
after(() => fs.rmSync(testData, { recursive: true, force: true }));
// The desktop boot registers the Claude Code provider (after LH_DATA_DIR is set).
const { bootDesktop } = await import("../src/server/boot.ts");
bootDesktop();
const { catalogContextLimits, catalogProviders, modelCatalog, validateChatSettings } = await import("@orbitutor/server/server/model-catalog.ts");
const { piEngineForSpec } = await import("@orbitutor/server/agent/models.ts");
const { readSettings, writeSettings } = await import("@orbitutor/server/store/settings.ts");
const { SETTINGS_FILE } = await import("@orbitutor/server/config.ts");
const { providerKeyPresent } = await import("@orbitutor/server/server/keys.ts");
const { setClaudeExecutableCheckForTests } = await import("../src/agent/claude-code/binary.ts");

process.env.OPENROUTER_API_KEY ??= "test-key-openrouter-catalog";

/** Runs fn with PATH and HOME pointed at a temp dir, so the CLI lookup only
 *  finds a claude binary when installed is true. */
function withClaudeInstalled(installed: boolean, fn: () => void, enabled = true): void {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-catalog-"));
	const saved = { PATH: process.env.PATH, HOME: process.env.HOME, npm_config_prefix: process.env.npm_config_prefix };
	const settings = readSettings();
	writeSettings({ ...(settings ?? { version: 1 }), claudeCode: { enabled } });

	if (installed) fs.writeFileSync(path.join(dir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
	process.env.PATH = dir;
	process.env.HOME = dir;
	delete process.env.npm_config_prefix;
	// Only the stub counts: a real CLI in a fixed directory (/opt/homebrew/bin)
	// must not make "missing" look installed on a developer machine.
	setClaudeExecutableCheckForTests((candidate) => path.dirname(candidate) === dir && fs.existsSync(candidate));

	try {
		fn();
	} finally {
		setClaudeExecutableCheckForTests(undefined);
		for (const [name, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		if (settings) writeSettings(settings);
		else fs.rmSync(SETTINGS_FILE, { force: true });
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

describe("the claude-code provider (native CLI authentication, no OrbiTutor key)", () => {
	it("modelCatalog() lists claude-code opus/sonnet/haiku/fable when the CLI is installed", () => {
		withClaudeInstalled(true, () => {
			const ids = modelCatalog()
				.models.filter((m) => m.provider === "claude-code")
				.map((m) => m.id);
			assert.deepEqual(ids, ["fable", "haiku", "opus", "sonnet"]);
		});
	});

	it("catalogProviders() marks claude-code present when the CLI is installed", () => {
		withClaudeInstalled(true, () => {
			const row = catalogProviders().find((p) => p.id === "claude-code");
			assert.deepEqual(row, { id: "claude-code", envVar: "", keyPresent: true });
		});
	});

	it("catalogProviders() marks claude-code absent and modelCatalog() hides it when the CLI is missing", () => {
		withClaudeInstalled(false, () => {
			const row = catalogProviders().find((p) => p.id === "claude-code");
			assert.equal(row?.keyPresent, false);
			assert.equal(
				modelCatalog().models.some((m) => m.provider === "claude-code"),
				false,
			);
		});
	});

	it("catalogContextLimits() never advertises placeholder CLI limits, even when installed", () => {
		withClaudeInstalled(true, () => {
			assert.equal(catalogContextLimits().has("claude-code:opus"), false);
		});
	});

	it('piEngineForSpec({ provider: "claude-code", id: "sonnet" }) resolves', () => {
		const engine = piEngineForSpec({ provider: "claude-code", id: "sonnet" });
		assert.equal(engine.model.provider, "claude-code");
		assert.equal(engine.model.id, "sonnet");
	});

	it('providerKeyPresent("claude-code") requires both explicit opt-in and executable presence', () => {
		withClaudeInstalled(true, () => assert.equal(providerKeyPresent("claude-code"), true));
		withClaudeInstalled(false, () => assert.equal(providerKeyPresent("claude-code"), false));
		withClaudeInstalled(true, () => {
			assert.equal(providerKeyPresent("claude-code"), false);
			assert.equal(catalogProviders().find((p) => p.id === "claude-code")?.keyPresent, false);
			assert(!modelCatalog().models.some((m) => m.provider === "claude-code"));
			assert.equal(validateChatSettings({ model: { provider: "claude-code", id: "sonnet" } }).ok, false);
		}, false);
	});
});
