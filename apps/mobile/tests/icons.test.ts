/**
 * Issue 22 phase D: the OrbiTutor icons (scripts/make-icons.mjs makes them
 * from assets/brand/). These checks read the committed files only.
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel));

/** Width, height and PNG color type from the IHDR chunk. */
function pngInfo(rel: string) {
	const b = read(rel);
	expect(b.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
	expect(b.subarray(12, 16).toString("ascii")).toBe("IHDR");
	return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), colorType: b[25] };
}

const appJson = JSON.parse(read("app.json").toString("utf8")).expo;

describe("the app icons", () => {
	it("the App Store icon is 1024 x 1024 with no alpha channel", () => {
		const info = pngInfo(appJson.icon.replace(/^\.\//, ""));
		expect(info).toMatchObject({ width: 1024, height: 1024 });
		// 2 = RGB. 6 (RGBA) or 4 (gray + alpha) has an alpha channel.
		expect(info.colorType).toBe(2);
	});

	it("the iOS icon document names only layers that exist", () => {
		const doc = appJson.ios.icon.replace(/^\.\//, "");
		const json = JSON.parse(read(path.join(doc, "icon.json")).toString("utf8"));
		const names: string[] = json.groups.flatMap((g: { layers: { "image-name": string }[] }) =>
			g.layers.map((l) => l["image-name"]),
		);
		expect(names).toEqual(["mark.svg", "glow.svg"]);
		for (const name of names)
			expect(fs.existsSync(path.join(ROOT, doc, "Assets", name))).toBe(true);
		expect(fs.readdirSync(path.join(ROOT, doc, "Assets")).sort()).toEqual(["glow.svg", "mark.svg"]);
	});

	it("the icon layers are the brand sources", () => {
		const doc = appJson.ios.icon.replace(/^\.\//, "");
		expect(
			read(path.join(doc, "Assets", "mark.svg")).equals(
				read("assets/brand/orbitutor-layer-mark.svg"),
			),
		).toBe(true);
		expect(
			read(path.join(doc, "Assets", "glow.svg")).equals(
				read("assets/brand/orbitutor-layer-glow.svg"),
			),
		).toBe(true);
	});

	it("each image that app.json names exists, with the expected size", () => {
		const splash = appJson.plugins.find(
			(p: unknown) => Array.isArray(p) && p[0] === "expo-splash-screen",
		)[1];
		const expected: [string, number][] = [
			[splash.image, 512],
			[splash.dark.image, 512],
			[appJson.android.adaptiveIcon.foregroundImage, 512],
			[appJson.android.adaptiveIcon.backgroundImage, 512],
			[appJson.android.adaptiveIcon.monochromeImage, 432],
			[appJson.web.favicon, 48],
		];
		for (const [rel, size] of expected) {
			expect(pngInfo(rel.replace(/^\.\//, ""))).toMatchObject({ width: size, height: size });
		}
	});
});
