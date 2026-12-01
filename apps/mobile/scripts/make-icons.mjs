// Make the app icons from the OrbiTutor brand sources in assets/brand/
// (issue 22 phase D). Run it again only when a source changes:
//
//   node scripts/make-icons.mjs
//
// It uses @resvg/resvg-js and pngjs from the desktop fork's node_modules
// (../learnharness, as `npm run e2e:mac`), so the phone repo gets no new
// dependency. Outputs (all committed):
//   - assets/learnharness.icon: the Icon Composer document for iOS 26
//     (one group: the mark over the glow). The file name changes in phase F.
//   - assets/images/icon.png: 1024 x 1024, no alpha channel (App Store).
//   - assets/images/splash-icon.png and splash-icon-dark.png: the mark,
//     cropped to its bounds, on a transparent background.
//   - assets/images/android-icon-{foreground,background,monochrome}.png.
//   - assets/images/favicon.png: the rounded tile, 48 x 48.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORK = path.resolve(ROOT, "..", "learnharness");
const BRAND = path.join(ROOT, "assets", "brand");
const IMAGES = path.join(ROOT, "assets", "images");
const ICON_DOC = path.join(ROOT, "assets", "learnharness.icon");

let Resvg, PNG;
try {
	const require = createRequire(path.join(FORK, "package.json"));
	({ Resvg } = require("@resvg/resvg-js"));
	({ PNG } = require("pngjs"));
} catch {
	console.error(
		`Cannot load @resvg/resvg-js and pngjs from ${FORK}/node_modules. Run npm ci in the desktop fork first.`,
	);
	process.exit(1);
}

const brand = (name) => fs.readFileSync(path.join(BRAND, name), "utf8");

/** Render an SVG to RGBA pixels at `size` x `size`. */
function render(svg, size) {
	const img = new Resvg(svg, { fitTo: { mode: "width", value: size } }).render();
	return { width: img.width, height: img.height, data: Buffer.from(img.pixels) };
}

function writePng(file, { width, height, data }, { alpha = true } = {}) {
	const png = new PNG({
		width,
		height,
		colorType: alpha ? 6 : 2,
		inputColorType: 6,
		inputHasAlpha: true,
	});
	data.copy(png.data);
	fs.writeFileSync(
		file,
		PNG.sync.write(png, { colorType: alpha ? 6 : 2, inputColorType: 6, inputHasAlpha: true }),
	);
	console.log(`${path.relative(ROOT, file)}  ${width} x ${height}${alpha ? "" : ", no alpha"}`);
}

/** The SVG with its viewBox cut to the drawn bounds plus `margin` (a part of the size). */
function cropped(svg, margin) {
	const box = new Resvg(svg).getBBox();
	if (!box) throw new Error("The mark has no drawn bounds.");
	const side = Math.max(box.width, box.height) * (1 + 2 * margin);
	const x = box.x + box.width / 2 - side / 2;
	const y = box.y + box.height / 2 - side / 2;
	return svg.replace(/viewBox="[^"]*"/, `viewBox="${x} ${y} ${side} ${side}"`);
}

const mark = brand("orbitutor-mark.svg");
const monoWhite = brand("orbitutor-mark-mono.svg").replaceAll("currentColor", "#ffffff");

// The App Store icon: the full square, no alpha channel.
writePng(path.join(IMAGES, "icon.png"), render(brand("orbitutor-appicon.svg"), 1024), {
	alpha: false,
});

// The splash: the mark alone, cropped (app.json sets its width).
const splash = render(cropped(mark, 0.02), 512);
writePng(path.join(IMAGES, "splash-icon.png"), splash);
writePng(path.join(IMAGES, "splash-icon-dark.png"), splash);

// Android adaptive icon: the mark keeps the 1024 canvas padding, so it stays
// inside the safe zone (the center 66 %).
writePng(path.join(IMAGES, "android-icon-foreground.png"), render(mark, 512));
writePng(
	path.join(IMAGES, "android-icon-background.png"),
	render(brand("orbitutor-layer-glow.svg"), 512),
);
writePng(path.join(IMAGES, "android-icon-monochrome.png"), render(monoWhite, 432));

writePng(path.join(IMAGES, "favicon.png"), render(brand("orbitutor-logo.svg"), 48));

// The Icon Composer document: the mark (top) over the glow (bottom).
const assets = path.join(ICON_DOC, "Assets");
fs.rmSync(assets, { recursive: true, force: true });
fs.mkdirSync(assets, { recursive: true });
fs.copyFileSync(path.join(BRAND, "orbitutor-layer-mark.svg"), path.join(assets, "mark.svg"));
fs.copyFileSync(path.join(BRAND, "orbitutor-layer-glow.svg"), path.join(assets, "glow.svg"));
const doc = {
	fill: { "automatic-gradient": "srgb:0.09412,0.09412,0.09412,1.00000" },
	groups: [
		{
			layers: [
				{ "image-name": "mark.svg", name: "mark" },
				{ "image-name": "glow.svg", name: "glow" },
			],
			shadow: { kind: "neutral", opacity: 0.5 },
			translucency: { enabled: true, value: 0.3 },
		},
	],
	"supported-platforms": { circles: ["watchOS"], squares: "shared" },
};
fs.writeFileSync(path.join(ICON_DOC, "icon.json"), `${JSON.stringify(doc, null, 2)}\n`);
console.log(`${path.relative(ROOT, ICON_DOC)}  mark.svg over glow.svg`);
