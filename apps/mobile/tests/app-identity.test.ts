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

/** The paid Apple Developer Program team (individual, active 2026-12-02).
 * Apple kept the id of the old free Personal Team for the paid team. */
const PAID_TEAM = "52B7323R6Q";

describe("the app identity", () => {
	it("is OrbiTutor with the release bundle id and scheme", () => {
		expect(expo.name).toBe("OrbiTutor");
		expect(expo.slug).toBe("orbitutor");
		expect(expo.scheme).toBe("orbitutor");
		expect(expo.ios.bundleIdentifier).toBe("com.orbitutor.app");
	});

	it("signs the release bundle id with the paid team", () => {
		expect(expo.ios.appleTeamId).toBe(PAID_TEAM);
	});

	it("names OrbiTutor in each permission text", () => {
		const texts = [
			expo.ios.infoPlist.NSLocalNetworkUsageDescription,
			expo.ios.infoPlist.NSMicrophoneUsageDescription,
			...expo.plugins
				.filter((p: unknown) => Array.isArray(p) && p[0] === "expo-camera")
				.map((p: [string, { cameraPermission: string }]) => p[1].cameraPermission),
			// expo-secure-store links the Face ID code, so the upload needs a text.
			...expo.plugins
				.filter((p: unknown) => Array.isArray(p) && p[0] === "expo-secure-store")
				.map((p: [string, { faceIDPermission: string }]) => p[1].faceIDPermission),
		];
		expect(texts).toHaveLength(4);
		for (const text of texts) expect(text).toMatch(/^OrbiTutor /);
	});
});

/** The "required reason" API types that Apple checks at the upload. */
type PrivacyApi = { NSPrivacyAccessedAPIType: string; NSPrivacyAccessedAPITypeReasons: string[] };

/** The reasons that each iOS library in node_modules declares for itself. */
function libraryReasons(): string[] {
	const found = new Set<string>();
	// The app's own node_modules and the monorepo root's, where npm workspaces hoist most libraries.
	const roots = [path.join(ROOT, "node_modules"), path.join(ROOT, "../../node_modules")];
	for (const modules of roots.filter((dir) => fs.existsSync(dir))) {
		for (const name of fs.readdirSync(modules)) {
			const file = path.join(modules, name, "ios", "PrivacyInfo.xcprivacy");
			if (!name.startsWith("expo") || !fs.existsSync(file)) continue;
			const text = fs.readFileSync(file, "utf8");
			for (const [, reason] of text.matchAll(/<string>([0-9A-Z]{4}\.\d)<\/string>/g))
				found.add(reason);
		}
	}
	return [...found].sort();
}

describe("the App Store upload details (issue 24 E)", () => {
	const manifest = expo.ios.privacyManifests;

	it("declares each API reason that an Expo library uses", () => {
		const declared = manifest.NSPrivacyAccessedAPITypes.flatMap(
			(api: PrivacyApi) => api.NSPrivacyAccessedAPITypeReasons,
		);
		const used = libraryReasons();
		expect(used).not.toHaveLength(0);
		expect(declared).toEqual(expect.arrayContaining(used));
	});

	it("declares no tracking", () => {
		expect(manifest.NSPrivacyTracking).toBe(false);
	});
});

/**
 * Old-name forms that stay, and why:
 * - The upstream links and the credit (`amosblomqvist/learnharness`,
 *   `learnharness.ai`, "upstream LearnHarness", "based on LearnHarness").
 * - The gateway text of a Mac that still runs LearnHarness (user-error.ts).
 * - The old Mac data folder (`Application Support/LearnHarness`), also as
 *   "LearnHarness or OrbiTutor".
 */
const ALLOWED = [
	/learnharness-app-backups/g,
	/(?:amosblomqvist|hrdkj)\/learnharness[\w.-]*/g,
	/learnharness\.ai/g,
	/[Uu]pstream LearnHarness/g,
	/(?:based on|same as|fork of|uses) \[?LearnHarness/g,
	/The LearnHarness server is not reachable\./g,
	/Application Support\/LearnHarness/g,
	/LearnHarness or OrbiTutor/g,
];

/** Code and agent rules. Docs keep their history and are not checked. */
const CHECKED =
	/^(?:src|modules|plugins|scripts|e2e|tests)\/|^(?:app\.json|package(?:-lock)?\.json|tsconfig\.json|metro\.config\.js|AGENTS\.md|README\.md)$|^\.github\//;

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
