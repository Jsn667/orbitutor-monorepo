/**
 * ThemeStore contract (core/ports.ts), run against every adapter: slug ids
 * only (never a built-in id), stored files re-validated on read (invalid ones
 * skipped, never thrown), the list sorted by id.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { BUILTIN_THEMES, type ThemeFile } from "@orbitutor/core/themes";
import type { SettingsHarness } from "./settings-harness.ts";

const base = BUILTIN_THEMES[0]!;
const file = (name: string, mode: "dark" | "light" = "dark"): ThemeFile => ({ name, mode, colors: { ...base.colors } });

export function themeStoreContract(h: SettingsHarness): void {
	describe(`ThemeStore contract (${h.name})`, () => {
		beforeEach(() => h.reset());
		const t = () => h.stores().themeStore;

		it("no custom themes on first boot", async () => {
			assert.deepEqual(t().listThemes(), []);
			assert.equal(t().readTheme("mine"), null);
			await h.reload();
			assert.deepEqual(t().listThemes(), []);
		});

		it("writes, reads and lists sorted by id; only name, mode and colors are kept", async () => {
			t().writeTheme("zeta", file("Zeta"));
			t().writeTheme("alpha", { ...file("Alpha", "light"), buttons: { primary: "#000000", onPrimary: "#ffffff" }, extra: 1 } as ThemeFile);
			for (const pass of ["live", "reloaded"]) {
				assert.deepEqual(t().listThemes().map((theme) => theme.id), ["alpha", "zeta"], pass);
				assert.deepEqual(t().readTheme("alpha"), { ...file("Alpha", "light"), id: "alpha", builtin: false }, pass);
				await h.reload();
			}
			t().writeTheme("zeta", file("Zeta two", "light"));
			await h.reload();
			assert.equal(t().readTheme("zeta")?.name, "Zeta two", "a write replaces the theme");
		});

		it("refuses invalid and built-in ids on write; reads them as null; delete ignores them", () => {
			for (const id of ["Bad Id", "../x", "", "a--b", base.id]) {
				assert.throws(() => t().writeTheme(id, file("X")), /Invalid custom theme id/, id);
				assert.equal(t().readTheme(id), null, id);
				t().deleteTheme(id);
			}
			assert.deepEqual(t().listThemes(), []);
		});

		it("delete removes a theme and is idempotent", async () => {
			t().writeTheme("mine", file("Mine"));
			t().deleteTheme("mine");
			t().deleteTheme("mine");
			assert.equal(t().readTheme("mine"), null);
			await h.reload();
			assert.deepEqual(t().listThemes(), []);
		});

		it("a stored theme that fails validation is skipped, never thrown", async () => {
			t().writeTheme("good", file("Good"));
			await h.injectTheme("bad", { name: "Bad", mode: "sepia", colors: {} });
			await h.injectTheme("worse", ["not", "a", "theme"]);
			assert.equal(t().readTheme("bad"), null);
			assert.equal(t().readTheme("worse"), null);
			assert.deepEqual(t().listThemes().map((theme) => theme.id), ["good"]);
		});

		it("reads are fresh objects", () => {
			t().writeTheme("mine", file("Mine"));
			const theme = t().readTheme("mine")!;
			theme.colors.background = "#123456";
			assert.notEqual(t().readTheme("mine")!.colors.background, "#123456");
		});
	});
}
