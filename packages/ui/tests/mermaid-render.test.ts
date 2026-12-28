/**
 * The renderer's own filter of remote pictures. The network test of both
 * layers runs in a real browser: apps/desktop/tests/diagram-network.test.ts.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { withoutRemotePictures } from "../src/components/mermaid-render.ts";

const remote = "https://pictures.example/p.png";

describe("withoutRemotePictures", () => {
	it("removes the picture key of an image node and keeps the rest", () => {
		assert.equal(withoutRemotePictures(`A@{ img: "${remote}", label: "Box" } --> B`), `A@{ x: "${remote}", label: "Box" } --> B`);
		for (const node of [`A@{img:${remote}}`, `A@{ "img": "${remote}" }`, `A@{ 'img' : ${remote} }`, `A@{ label: "Box", img: "//pictures.example/p" }`, `A@{\r\n  label: Box\r\n  img: ${remote}\r\n}`, `A@{\n\timg:\n    ${remote}\n}`]) {
			assert.doesNotMatch(withoutRemotePictures(node), /img/, node);
		}
		assert.equal(withoutRemotePictures(`A@{ img: "${remote}" }\nB@{ img: "${remote}" }`).match(/img/), null, "each node");
	});

	it("does not change a picture inside the diagram, a label or other text", () => {
		for (const chart of [
			'A@{ img: "data:image/png;base64,AAAA", label: "Pic" }', "A@{ img: data:image/png;base64,AAAA }", 'A@{ shape: cyl, label: "img: x" }',
			"A[img: x] --> B{img}", "A@{ shape: rect }\nB[\", img: x\"]", "A@{ bigimg: 1, img2: 2 }",
		]) assert.equal(withoutRemotePictures(chart), chart);
	});

	it("does not change quoted text", () => {
		for (const chart of [
			'A@{ shape: rect, label: "Formats, img: png" }', "A@{ shape: rect, label: 'Formats, img: png' }",
			'A@{ shape: rect, label: "Formats\n img: png" }', 'A["Use @{ img: x }"] --> B', "%% 5\" wide, A@{ img: x }\nA --> B",
		]) assert.equal(withoutRemotePictures(chart), chart);
	});

	it("finds the key next to quoted text, a brace or a comment with a quote", () => {
		for (const [before, after] of [
			[`A@{ label: "a {b} c", img: "${remote}" }`, `A@{ label: "a {b} c", x: "${remote}" }`],
			[`A@{ label: "a } b, img: c", img: "${remote}" }`, `A@{ label: "a } b, img: c", x: "${remote}" }`],
			[`A@{ label: 'It''s, img: c', img: ${remote} }`, `A@{ label: 'It''s, img: c', x: ${remote} }`],
			[`A@{ label: It's, img: ${remote} }`, `A@{ label: It's, x: ${remote} }`],
			[`%% 5" wide\nA@{ img: "${remote}" }`, `%% 5" wide\nA@{ x: "${remote}" }`],
		] as const) assert.equal(withoutRemotePictures(before), after);
	});

	it("is fast on a long hostile chart", () => {
		for (const part of ["@{", "@{,", "@{\n", " ", "\n", ",", "@{ img", '"', "@{\"", "'", ": '", ": ", "\n%%", "@{\"a\"", ", img ", "\n ", "img: "]) {
			for (const start of ["", "@{", '@{ label: "', "@{ label: '"]) {
				const started = performance.now();
				withoutRemotePictures(start + part.repeat(50_000 / part.length));
				assert.ok(performance.now() - started < 500, JSON.stringify([start, part]));
			}
		}
	});
});
