// Check that every desktop download on the website exists (README.md,
// "Desktop downloads"). Run it after the release is published and before the
// website PR merges:
//
//   node apps/website/scripts/check-download-links.mjs
//
// It reads the home page source (app/page.tsx), sends one HEAD request to each download
// button and to the release notes link, and follows GitHub's redirect. It
// fails on any status other than 200. A draft release fails here, because
// GitHub gives 404 for the files of a draft. It sends no data and needs no
// token. It is not part of CI, because it needs the network.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "app", "page.tsx"), "utf8");

const downloads = [...html.matchAll(/<a\s[^>]*data-download="([^"]+)"[^>]*href="([^"]+)"/g)].map(
	(m) => ({ name: m[1], url: m[2] }),
);
const RELEASE_TAG = "https://github.com/Jsn667/orbitutor-monorepo/releases/tag/";
const notes = [...html.matchAll(/href="([^"]+)"/g)]
	.map((m) => m[1])
	.find((url) => url.startsWith(RELEASE_TAG));
const links = [...downloads, ...(notes ? [{ name: "release notes", url: notes }] : [])];

if (downloads.length === 0 || !notes) {
	console.error("No download buttons or no release notes link in app/page.tsx.");
	process.exit(1);
}

let failed = 0;
for (const { name, url } of links) {
	try {
		const res = await fetch(url, { method: "HEAD", redirect: "follow" });
		const size = res.headers.get("content-length");
		const mb = size && res.status === 200 ? ` (${(Number(size) / 1024 / 1024).toFixed(1)} MB)` : "";
		console.log(`${res.status === 200 ? "ok  " : "FAIL"} ${res.status} ${name}${mb}: ${url}`);
		if (res.status !== 200) failed += 1;
	} catch (error) {
		console.log(`FAIL ${name}: ${url} (${error.message})`);
		failed += 1;
	}
}

if (failed > 0) {
	console.error(`${failed} of ${links.length} links failed. Do not merge the website change yet.`);
	process.exit(1);
}
console.log(`All ${links.length} links work.`);
