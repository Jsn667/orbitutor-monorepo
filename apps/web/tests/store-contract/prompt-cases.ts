/**
 * PromptOverrideStore contract (core/ports.ts), run against every adapter.
 * The store cases moved here from tests/prompt-overrides.test.ts ("the
 * override store"); the segment discovery and route pins stay there.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { SettingsHarness } from "./settings-harness.ts";

export function promptOverrideStoreContract(h: SettingsHarness): void {
	describe(`PromptOverrideStore contract (${h.name})`, () => {
		beforeEach(() => h.reset());
		const p = () => h.stores().promptOverrideStore;

		it("listOverrides is empty at first, then lists written segments sorted", async () => {
			assert.deepEqual(p().listOverrides(), []);
			p().writeOverride("teacher/20-teaching.md", "custom teaching");
			p().writeOverride("system-prompt.md", "custom base");
			p().writeOverride("shared/10-personality.md", "custom shared");
			for (const pass of ["live", "reloaded"]) {
				assert.deepEqual(p().listOverrides(), ["shared/10-personality.md", "system-prompt.md", "teacher/20-teaching.md"], pass);
				await h.reload();
			}
		});

		it("readOverride round-trips exact text; delete removes idempotently; invalid paths no-op", async () => {
			const text = "custom probe-done\n\n  with spacing, unicode ✓ and a trailing newline\n";
			p().writeOverride("prober/30-probe-done.md", text);
			await h.reload();
			assert.equal(p().readOverride("prober/30-probe-done.md"), text);
			p().writeOverride("prober/30-probe-done.md", "");
			await h.reload();
			assert.equal(p().readOverride("prober/30-probe-done.md"), "", "an empty override is still an override");
			p().deleteOverride("prober/30-probe-done.md");
			assert.equal(p().readOverride("prober/30-probe-done.md"), null);
			p().deleteOverride("prober/30-probe-done.md"); // again: no throw
			await h.reload();
			assert.equal(p().readOverride("prober/30-probe-done.md"), null);
			// traversal junk never reaches storage
			for (const bad of ["../evil.md", "/etc/passwd", "teacher/README.md", "teacher/sub/10-x.md", ""]) {
				p().writeOverride(bad, "nope");
				assert.equal(p().readOverride(bad), null, bad);
				p().deleteOverride(bad);
			}
			await h.reload();
			assert.deepEqual(p().listOverrides(), []);
		});
	});
}
