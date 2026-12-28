/**
 * Transport security (docs/TRANSPORT-SECURITY.md): the ATS policy comes from
 * one config plugin, and the policy that app.json picks gives the Info.plist
 * that the pinned transport needs.
 */
import fs from "node:fs";
import path from "node:path";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../plugins/with-transport-security");

const appJson = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "app.json"), "utf8")).expo;

/** iOS ignores NSAllowsArbitraryLoads when one of these keys is present. */
const CANCELS_ARBITRARY_LOADS = [
	"NSAllowsLocalNetworking",
	"NSAllowsArbitraryLoadsInWebContent",
	"NSAllowsArbitraryLoadsForMedia",
	"NSExceptionDomains",
];

function pluginEntry(): [string, { policy: string }] {
	const entry = appJson.plugins.find(
		(p: unknown) => Array.isArray(p) && p[0] === "./plugins/with-transport-security",
	);
	expect(entry).toBeDefined();
	return entry;
}

test("app.json sets the ATS policy only through the plugin", () => {
	const [, options] = pluginEntry();
	expect(plugin.POLICIES).toContain(options.policy);
	expect(appJson.ios.infoPlist.NSAppTransportSecurity).toBeUndefined();
});

test("the pinned policy turns ATS off with no key that cancels it", () => {
	const ats = plugin.transportSecurity("pinned");
	expect(ats).toEqual({ NSAllowsArbitraryLoads: true });
	for (const key of CANCELS_ARBITRARY_LOADS) expect(ats).not.toHaveProperty(key);
});

test("the local-only policy keeps ATS on and allows only local networking", () => {
	expect(plugin.transportSecurity("local-only")).toEqual({ NSAllowsLocalNetworking: true });
});

test("an unknown policy stops the build with a clear message", () => {
	expect(() => plugin.transportSecurity("open")).toThrow(/unknown policy "open"/);
});

test("the plugin replaces the whole ATS dictionary in the Info.plist", () => {
	// withInfoPlist adds a mod; run it on a plist that has keys from another policy.
	const config = plugin({ name: "t", slug: "t" }, { policy: "pinned" });
	const mod = config.mods.ios.infoPlist;
	return mod({
		...config,
		modResults: { NSAppTransportSecurity: { NSAllowsLocalNetworking: true }, CFBundleName: "x" },
		modRequest: { platform: "ios", introspect: true },
	}).then((result: { modResults: Record<string, unknown> }) => {
		expect(result.modResults.NSAppTransportSecurity).toEqual({ NSAllowsArbitraryLoads: true });
		expect(result.modResults.CFBundleName).toBe("x");
	});
});

test("the pinned policy is safe only while app code has no other way to the network", () => {
	const config = require("../eslint.config.js");
	const src = config.find(
		(entry: { files?: string[]; rules?: Record<string, unknown> }) =>
			entry.files?.includes("src/**/*.{ts,tsx}") && entry.rules?.["no-restricted-globals"],
	);
	expect(src).toBeDefined();
	const globals = (src.rules["no-restricted-globals"] as unknown[])
		.slice(1)
		.map((g) => (g as { name: string }).name);
	expect(globals).toEqual(
		expect.arrayContaining(["fetch", "XMLHttpRequest", "WebSocket", "EventSource"]),
	);
});

test("native network code is only in the audited files", () => {
	// docs/TRANSPORT-SECURITY.md: the pinned session to the Mac, and the
	// Deepgram socket (issue 07), and the return address of the ChatGPT sign-in,
	// which listens only on 127.0.0.1 (issue 16), and the research pages (D-030).
	// A new native path needs an audit first.
	const allowed = new Set([
		"modules/pinned-fetch/ios/PinnedSession.swift",
		"modules/dictation/ios/DeepgramRun.swift",
		"modules/loopback-auth/ios/LoopbackServer.swift",
		"modules/page-reader/ios/PageReader.swift",
	]);
	const root = path.join(__dirname, "..");
	const network = /URLSession\(|URLSession\.shared|NWConnection|CFStreamCreate|nw_connection/;
	const found: string[] = [];
	for (const module of fs.readdirSync(path.join(root, "modules"))) {
		const ios = path.join(root, "modules", module, "ios");
		if (!fs.existsSync(ios)) continue;
		for (const file of fs.readdirSync(ios)) {
			if (!file.endsWith(".swift")) continue;
			const rel = `modules/${module}/ios/${file}`;
			if (network.test(fs.readFileSync(path.join(ios, file), "utf8"))) found.push(rel);
		}
	}
	expect(found.sort()).toEqual([...allowed].sort());
});

test("the Deepgram socket goes only to Deepgram's host, with the system's certificate check", () => {
	const source = fs.readFileSync(
		path.join(__dirname, "..", "modules/dictation/ios/DeepgramRun.swift"),
		"utf8",
	);
	expect(source).toContain('public static let host = "api.deepgram.com"');
	expect(source).toContain('parts.scheme = "wss"');
	// A challenge for another host is refused; Deepgram's gets the default (system) trust.
	expect(source).toMatch(
		/protectionSpace\.host == allowedHost[\s\S]*cancelAuthenticationChallenge/,
	);
	expect(source).toContain(".performDefaultHandling");
	// The app's only public way in takes a language, not a URL.
	expect(source).toMatch(/public convenience init\(\s*language: String, token: String/);
	expect(source).not.toMatch(/public (convenience )?init\(\s*url:/);
});

test("the ChatGPT return address listens only on this phone", () => {
	const source = fs.readFileSync(
		path.join(__dirname, "..", "modules/loopback-auth/ios/LoopbackServer.swift"),
		"utf8",
	);
	expect(source).toContain("requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback)");
});

test("only the provider network file may go around the pinned transport", () => {
	const config = require("../eslint.config.js");
	const open = config.filter(
		(entry: { rules?: Record<string, unknown> }) =>
			entry.rules?.["no-restricted-imports"] === "off",
	);
	expect(open.map((entry: { files: string[] }) => entry.files)).toEqual([
		["src/lib/provider-network.ts"],
	]);
});

test("the page reader takes no header, port or address from the app (D-030)", () => {
	const read = (file: string) =>
		fs.readFileSync(path.join(__dirname, "..", "modules/page-reader/ios", file), "utf8");
	expect(read("PageReader.swift")).toMatch(
		/public convenience init\(\s*host: String, path: String, seconds: Double,/,
	);
	expect(read("PageReader.swift").match(/public (convenience )?init/g)).toEqual([
		"public convenience init",
	]);
	expect(read("PageReader.swift")).not.toMatch(/HTTPCookieStorage|URLSession|Authorization/);
	expect(read("PageReaderModule.swift")).toContain(
		"(id: String, host: String, path: String, seconds: Double, promise: Promise)",
	);
});

test("only the page fetch uses the page reader, and only the research tool uses the page fetch", () => {
	const src = path.join(__dirname, "..", "src");
	const files = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) =>
		/\.tsx?$/.test(f),
	);
	const using = (text: RegExp) =>
		files.filter((f) => text.test(fs.readFileSync(path.join(src, f), "utf8"))).sort();
	expect(using(/modules\/page-reader|"PageReader"/)).toEqual(["lib/page-fetch.ts"]);
	expect(using(/lib\/page-fetch"/)).toEqual(["solo/phone-lessons.ts"]);
});
