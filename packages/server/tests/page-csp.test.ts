/** The network policy of the app's pages (docs/adr/0007-page-network-policy.md). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { orbitutorNextConfig } from "../next-config.ts";
import { pageCsp } from "../src/server/page-csp.ts";

const CDN = ["https://cdn.jsdelivr.net", "https://unpkg.com", "https://cdnjs.cloudflare.com"];
const directives = (policy: string) => Object.fromEntries(policy.split("; ").map((part) => [part.split(" ")[0]!, part.split(" ").slice(1)]));
const images = (picture?: string | null) => directives(pageCsp(picture))["img-src"]!.slice(3);

describe("the page policy", () => {
	it("permits only the app's own images, media, fonts and styles, and the demo CDN for fonts and styles", () => {
		assert.deepEqual(directives(pageCsp()), {
			"img-src": ["'self'", "data:", "blob:"],
			"media-src": ["'self'", "data:", "blob:"],
			"font-src": ["'self'", "data:", ...CDN],
			"style-src": ["'self'", "'unsafe-inline'", ...CDN],
		});
	});

	it("adds the exact profile picture, without its query", () => {
		assert.deepEqual(images("https://lh3.googleusercontent.com/a/ACg8oc-x=s96-c"), ["https://lh3.googleusercontent.com/a/ACg8oc-x=s96-c"]);
		assert.deepEqual(images("https://pictures.example:8443/p.png?size=9#x"), ["https://pictures.example:8443/p.png"]);
	});

	it("never lets a picture URL open a host, a folder or another directive", () => {
		for (const url of ["", null, "not a url", "http://pictures.example/p.png", "data:image/png,x", "javascript:x", "https://pictures.example", "https://pictures.example/", "https://pictures.example/a/",
			"https://*/a.png", "https://*.example.com/a.png", "https://a;img-src/b.png", "https://a,b/c.png", "https://a'b/c.png"]) {
			assert.deepEqual(images(url), [], String(url));
		}
		const hostile = pageCsp("https://user:pass@pictures.example/a; script-src *,img-src *\r\nx: y");
		assert.deepEqual(directives(hostile)["img-src"]!.slice(3), ["https://pictures.example/a%3B%20script-src%20*%2Cimg-src%20*x:%20y"]);
		assert.equal(hostile.split(";").length, 4);
		assert.doesNotMatch(hostile, /[,\r\n]/);
	});

	it("is on every path of an app that uses the shared Next config", async () => {
		assert.deepEqual(await orbitutorNextConfig(import.meta.dirname).headers?.(), [
			{ source: "/:path*", headers: [{ key: "Content-Security-Policy", value: pageCsp() }] },
		]);
	});
});
