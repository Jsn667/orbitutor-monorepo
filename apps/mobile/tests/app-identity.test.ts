/**
 * Issue 22 phase F: the phone app is OrbiTutor. These checks keep the app
 * identity (issue 23 D2 and D3) and stop the old name from coming back in
 * code. They read the committed files only.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const expo = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8")).expo;

/** The free Personal Team. Forum reports say that a free team keeps a bundle
 * id that it registers, so `com.orbitutor.app` must never build with it. */
const FREE_TEAM = "52B7323R6Q";

describe("the app identity", () => {
	it("is OrbiTutor with the release bundle id and scheme", () => {
		expect(expo.name).toBe("OrbiTutor");
		expect(expo.slug).toBe("orbitutor");
		expect(expo.scheme).toBe("orbitutor");
		expect(expo.ios.bundleIdentifier).toBe("com.orbitutor.app");
	});

	it("never signs the release bundle id with the free team", () => {
		expect(expo.ios.appleTeamId).not.toBe(FREE_TEAM);
	});

	it("names OrbiTutor in each permission text", () => {
		const texts = [
			expo.ios.infoPlist.NSLocalNetworkUsageDescription,
			expo.ios.infoPlist.NSMicrophoneUsageDescription,
			...expo.plugins
				.filter((p: unknown) => Array.isArray(p) && p[0] === "expo-camera")
				.map((p: [string, { cameraPermission: string }]) => p[1].cameraPermission),
		];
		expect(texts).toHaveLength(3);
		for (const text of texts) expect(text).toMatch(/^OrbiTutor /);
	});
});

/**
 * Old-name forms that stay, and why:
 * - `../learnharness` and the folder names: the local folders and the GitHub
 *   repos keep their names until issue 22 phase G.
 * - The upstream links and the credit (`amosblomqvist/learnharness`,
 *   `learnharness.ai`, "upstream LearnHarness", "based on LearnHarness").
 * - The gateway text of a Mac that still runs LearnHarness (user-error.ts).
 * - The old Mac data folder (`Application Support/LearnHarness`), also as
 *   "LearnHarness or OrbiTutor".
 */
const ALLOWED = [
	/(?:^|[^\w-])learnharness(?:-mobile)?(?=[/"'`\s,)\]}:]|$)/g,
	/learnharness-(?:mobile|app-backups)/g,
	/(?:cnovelles|amosblomqvist|hrdkj)\/learnharness[\w.-]*/g,
	/learnharness\.ai/g,
	/[Uu]pstream LearnHarness/g,
	/(?:based on|same as|fork of|uses) \[?LearnHarness/g,
	/The LearnHarness server is not reachable\./g,
	/Application Support\/LearnHarness/g,
	/LearnHarness or OrbiTutor/g,
];

/** Code and agent rules. Docs keep their history and are not checked. */
const CHECKED =
	/^(?:src|modules|plugins|scripts|e2e|tests)\/|^(?:app\.json|AGENTS\.md|README\.md)$/;

function trackedFiles(): string[] {
	return execFileSync("git", ["ls-files"], { cwd: ROOT })
		.toString()
		.split("\n")
		.filter(
			(f) => CHECKED.test(f) && f !== "tests/website.test.ts" && f !== "tests/app-identity.test.ts",
		);
}

describe("the old name", () => {
	it("is only in the allowed forms", () => {
		const found: string[] = [];
		for (const file of trackedFiles()) {
			const full = path.join(ROOT, file);
			if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) continue;
			const text = fs.readFileSync(full, "utf8");
			text.split("\n").forEach((line, i) => {
				let rest = line;
				for (const re of ALLOWED) rest = rest.replace(re, "");
				if (/learnharness/i.test(rest)) found.push(`${file}:${i + 1}: ${line.trim()}`);
			});
		}
		expect(found).toEqual([]);
	});

	it("finds a new old-name text", () => {
		let rest = 'title: "LearnHarness"';
		for (const re of ALLOWED) rest = rest.replace(re, "");
		expect(rest).toMatch(/LearnHarness/);
	});
});
