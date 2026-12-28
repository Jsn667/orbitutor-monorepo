/**
 * A Mermaid diagram is model output that becomes part of the page. It must
 * send no request (docs/adr/0007-page-network-policy.md). The app's own
 * renderer runs in a real Chrome, next to a local server that records each
 * request. Each layer runs alone too: the page policy, and the renderer's own
 * filter. Skipped when there is no Chrome, except on CI.
 */
import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { build } from "esbuild";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { resolveChromeExecutablePath } from "@orbitutor/server/agent/subagents/headless.ts";
import { demoSandboxPage } from "@orbitutor/core/demo-sandbox";
import { pageCsp } from "@orbitutor/server/server/page-csp.ts";
import nextConfig from "../next.config.ts";

type Url = (name: string) => string;
const init = (config: object) => `%%{init: ${JSON.stringify(config)}}%%\nflowchart LR\n  A --> B`;
const label = (html: string) => `flowchart LR\n  A["${html}"] --> B`;

/** Ways that the renderer's filter stops too: the diagram still shows. */
const FILTERED: Record<string, (u: Url) => string> = {
	"a label image": (u) => label(`<img src='${u("a")}'><picture><img srcset='${u("b")} 1x'></picture>`),
	"label media": (u) => label(`<video src='${u("a")}' poster='${u("b")}'></video><audio src='${u("c")}'></audio>`),
	"a label input": (u) => label(`<input type='image' src='${u("a")}'>`),
	"a table background": (u) => label(`<table background='${u("a")}'><tr><td>x</td></tr></table>`),
	"an SVG image in a label": (u) => label(`<svg><image href='${u("a")}'/><filter id='f'><feImage href='${u("b")}'/></filter></svg>`),
	"an edge label": (u) => `flowchart LR\n  A -- "<img src='${u("a")}'>" --> B`,
	"a mindmap": (u) => `mindmap\n  root["<img src='${u("a")}'>"]`,
	"a state": (u) => `stateDiagram-v2\n  s1 : <img src='${u("a")}'>`,
	"theme CSS": (u) => init({ themeCSS: `foreignObject div{background-image:url(${u("a")})}` }),
	"theme CSS in front matter": (u) => `---\nconfig:\n  themeCSS: "foreignObject div{background-image:url(${u("a")})}"\n---\nflowchart LR\n  A --> B`,
	"the font family": (u) => init({ fontFamily: `x; background-image:url(${u("a")})` }),
	"its own filter": (u) => `%%{init: {"secure": [], "securityLevel": "loose", "dompurifyConfig": {"ADD_TAGS": ["img"]}}}%%\n${label(`<img src='${u("a")}'>`)}`,
	"an image node": (u) => `flowchart LR\n  A@{ img: "${u("a")}", label: "Box" } --> B`,
	"an image node in lines": (u) => `flowchart LR\n  A@{\n    label: Box\n    "img": ${u("a")}\n  }`,
	"an image node with a brace in its label": (u) => `flowchart LR\n  A@{ label: "a } b", img: "${u("a")}" } --> B`,
};
/** Ways that only the page policy stops. */
const POLICY_ONLY: Record<string, (u: Url) => string> = {
	"a label style": (u) => label(`<b style='background:url(${u("a")})'>x</b>`),
	"a state style": (u) => `stateDiagram-v2\n  classDef k background-image:url(${u("a")})\n  s1:::k --> s2`,
	"a sequence color": (u) => `sequenceDiagram\n  rect url(${u("a")})\n  A->>B: x\n  end`,
	"an escaped image node": (u) => `flowchart LR\n  A@{ "\\x69mg": "${u("a")}", label: "Box" } --> B`,
};

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const listen = (server: http.Server) => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));

const chrome = resolveChromeExecutablePath();
describe("a diagram in a real Chrome", { skip: chrome || process.env.CI ? false : "no Chrome (set CHROME_PATH)", timeout: 180_000 }, () => {
	let browser: Browser;
	let app = "";
	let outside = "";
	let connections = 0;
	const hits: string[] = [];
	let policies: Record<string, string>;
	const files = new Map<string, Uint8Array>();
	const outsideServer = http.createServer((request, response) => {
		hits.push(request.url!);
		response.writeHead(200, { "content-type": "image/png", "access-control-allow-origin": "*", connection: "close" });
		response.end(PIXEL);
	}).on("connection", () => { connections++; });
	const appServer = http.createServer((request, response) => {
		const url = new URL(request.url!, "http://app");
		const file = files.get(url.pathname);
		if (file) return void response.writeHead(200, { "content-type": "text/javascript" }).end(file);
		if (url.pathname === "/pixel.png") return void response.writeHead(200, { "content-type": "image/png" }).end(PIXEL);
		const policy = policies[url.pathname.slice(1)];
		response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...(policy ? { "content-security-policy": policy } : {}) });
		response.end("<!doctype html><body><div id=out></div></body>");
	});

	before(async () => {
		const rules = await nextConfig.headers!();
		policies = {
			desktop: rules[0]!.headers.find((header) => header.key === "Content-Security-Policy")!.value,
			web: pageCsp("https://pictures.example/a/me.png?s=96"),
		};
		const ui = path.resolve(import.meta.dirname, "../../../packages/ui/src/components");
		const bundle = await build({
			stdin: { contents: `export * from "./mermaid-render.ts"; export { default as mermaid } from "mermaid";`, resolveDir: ui, loader: "ts" },
			bundle: true, format: "esm", splitting: true, write: false, outdir: "/", entryNames: "renderer", logLevel: "silent",
		});
		for (const file of bundle.outputFiles) files.set(`/${path.basename(file.path)}`, file.contents);
		app = await listen(appServer);
		outside = await listen(outsideServer);
		browser = await puppeteer.launch({ executablePath: chrome!, headless: true, args: process.env.CI ? ["--no-sandbox"] : [] });
	});
	after(async () => {
		await browser?.close();
		for (const server of [appServer, outsideServer]) {
			server.closeAllConnections();
			server.close();
		}
	});

	/** Gives the last request the time to start. */
	const settle = (page: Page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 150)));
	/** Draws a chart: `plain` is Mermaid with `strict` only, without our filter. */
	async function draw(policy: string, chart: string, plain = false) {
		const page = await browser.newPage();
		try {
			await page.goto(`${app}/${policy}`);
			hits.length = connections = 0;
			const result = await page.evaluate(async (chart, plain) => {
				const url = "/renderer.js";
				const { renderMermaid, mermaid } = await import(url);
				try {
					if (plain) mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true });
					const svg: string = plain ? (await mermaid.render("plain", chart)).svg : await renderMermaid(chart, "light");
					const out = document.getElementById("out")!;
					out.innerHTML = svg;
					return { text: out.textContent, shapes: out.querySelectorAll("svg g").length, error: "" };
				} catch (error) {
					return { text: "", shapes: 0, error: (error as Error).message };
				}
			}, chart, plain);
			await settle(page);
			// A kept connection can hide a request, and a request can fail after it connects.
			return { ...result, sent: Math.max(hits.length, connections) };
		} finally {
			await page.close();
		}
	}
	const u: Url = (name) => `${outside}/${name}`;

	for (const [name, chart] of Object.entries({ ...FILTERED, ...POLICY_ONLY })) {
		it(`${name}: sends nothing`, async () => {
			const control = await draw("", chart(u), true);
			assert.ok(control.sent > 0, `the control must send a request ${control.error}`);
			assert.deepEqual([(await draw("desktop", chart(u), true)).sent, (await draw("web", chart(u), true)).sent], [0, 0], "the policy alone");
			if (name in FILTERED) {
				const filtered = await draw("", chart(u));
				assert.deepEqual([filtered.sent, filtered.error, filtered.shapes > 0], [0, "", true], "the filter alone");
			}
			const both = await draw("desktop", chart(u));
			assert.equal(both.sent, 0);
			assert.equal(both.error, name === "an escaped image node" ? "A picture in this diagram cannot be shown." : "");
		});
	}

	it("keeps the label of an image node, and a picture inside the diagram", async () => {
		assert.match((await draw("desktop", FILTERED["an image node"]!(u))).text!, /Box/);
		const chart = `flowchart LR\n  A@{ img: "data:image/png;base64,${PIXEL.toString("base64")}", label: "Pic", w: 60, h: 60 }`;
		const page = await browser.newPage();
		await page.goto(`${app}/desktop`);
		assert.equal(await page.evaluate(async (chart) => {
			const url = "/renderer.js";
			const { renderMermaid } = await import(url);
			document.getElementById("out")!.innerHTML = await renderMermaid(chart, "light");
			return document.querySelectorAll("#out image").length;
		}, chart), 1);
		await page.close();
	});

	it("gives the picture text only for a picture that the browser cannot show", async () => {
		const page = await browser.newPage();
		await page.goto(`${app}/desktop`);
		const messages = await page.evaluate(async (chart) => {
			const url = "/renderer.js";
			const { renderMermaid } = await import(url);
			const messages: string[] = [];
			for (const name of ["EncodingError", "AbortError"]) {
				HTMLImageElement.prototype.decode = () => Promise.reject(new DOMException("other text", name));
				messages.push(await renderMermaid(chart, "light").then(() => "drawn", (error: Error) => error.message));
			}
			return messages;
		}, `flowchart LR\n  A@{ img: "data:image/png;base64,${PIXEL.toString("base64")}" }`);
		assert.deepEqual(messages, ["A picture in this diagram cannot be shown.", "other text"]);
		await page.close();
	});

	it("draws normal diagrams exactly as Mermaid's own strict mode does", async () => {
		const page = await browser.newPage();
		await page.goto(`${app}/desktop`);
		for (const chart of [
			`flowchart TD\n  A["One<br/>two <b>bold</b> x<sub>1</sub> <span style='color:red'>red</span>"] -->|yes| B{"A long label that must wrap because it has very many words in it"}\n  subgraph S["Group"]\n  B --> C[(DB)]\n  end\n  classDef hot fill:#f96\n  class A hot`,
			"flowchart LR\n  A[\"`**Bold** and *italic*\n  second line`\"] --> B[\"$$x^2$$\"]\n  B --> C@{ shape: cyl, label: \"Formats, img: x\" }",
			"%%{init: {\"theme\": \"forest\", \"themeVariables\": {\"primaryColor\": \"#ff0000\"}, \"flowchart\": {\"curve\": \"linear\"}}}%%\nflowchart LR\n  A --> B",
			"sequenceDiagram\n  actor U\n  U->>S: a<br/>b\n  Note right of S: note",
			"classDiagram\n  class A{\n  +run() void\n  }\n  A <|-- B : is a",
			"stateDiagram-v2\n  [*] --> Idle\n  Idle --> Run : go<br/>now",
			"mindmap\n  root((Center))\n    A[one<br/>two]",
			"architecture-beta\n  group g(cloud)[API]\n  service s(server)[S] in g",
		]) {
			const [ours, plain] = await page.evaluate(async (chart) => {
				const url = "/renderer.js";
				const { renderMermaid, mermaidConfig, mermaid } = await import(url);
				const out = document.getElementById("out")!;
				const { dompurifyConfig: _filter, secure: _secure, ...plain } = mermaidConfig("light");
				const drawings: string[] = [];
				for (const ours of [true, false]) {
					if (!ours) mermaid.initialize({ startOnLoad: false, suppressErrorRendering: true, ...plain });
					out.innerHTML = ours ? await renderMermaid(chart, "light") : (await mermaid.render("plain", chart)).svg;
					// Element names, texts and sizes: ids are different in each render.
					drawings.push([...out.querySelectorAll("svg, svg *")].map((element) => {
						const { width, height } = element.getBoundingClientRect();
						return `${element.localName} ${Math.round(width)}x${Math.round(height)} ${element.localName === "style" || element.children.length ? "" : element.textContent}`;
					}).join("\n"));
				}
				return drawings;
			}, chart);
			assert.ok(ours!.length > 100);
			assert.equal(ours, plain, chart);
		}
		await page.close();
	});

	it("keeps the app's own images, the profile picture, and a demo with its data images and CDN styles", async () => {
		const page = await browser.newPage();
		const requested: string[] = [];
		await page.setRequestInterception(true);
		page.on("request", (request) => {
			if (request.url().startsWith(app) || request.url().startsWith("data:")) return void request.continue();
			requested.push(request.url());
			void request.respond({ status: 200, contentType: request.resourceType() === "stylesheet" ? "text/css" : "image/png", body: request.resourceType() === "stylesheet" ? "p{color:red}" : PIXEL });
		});
		await page.goto(`${app}/web`);
		const data = `data:image/png;base64,${PIXEL.toString("base64")}`;
		const loads = (sources: string[]) => page.evaluate((sources) => Promise.all(sources.map((src) => new Promise<boolean>((resolve) => {
			const image = new Image();
			image.onload = () => resolve(true);
			image.onerror = () => resolve(false);
			image.src = src;
		}))), sources);
		const blob = await page.evaluate(async () => URL.createObjectURL(await (await fetch("/pixel.png")).blob()));
		assert.deepEqual(await loads(["/pixel.png", data, blob, "https://pictures.example/a/me.png?s=96"]), [true, true, true, true]);
		assert.deepEqual(await loads(["https://pictures.example/a/other.png", "https://other.example/a/me.png"]), [false, false]);
		const demo = `<link rel=stylesheet href="https://cdn.jsdelivr.net/x.css"><p>x</p><img src="${data}"><img src="https://other.example/demo.png">
			<script>onload=()=>parent.postMessage([getComputedStyle(document.querySelector("p")).color,...[...document.images].map(i=>i.naturalWidth)],"*")</script>`;
		assert.deepEqual(await page.evaluate((demo) => new Promise((resolve) => {
			addEventListener("message", (event) => resolve(event.data));
			const frame = document.createElement("iframe");
			frame.setAttribute("sandbox", "allow-scripts");
			frame.srcdoc = demo;
			document.body.append(frame);
		}), demo), ["rgb(255, 0, 0)", 1, 0]);
		assert.deepEqual(requested, ["https://pictures.example/a/me.png?s=96", "https://cdn.jsdelivr.net/x.css"]);

		// The real page of a demo (ADR 0006): two frames that inherit the policy of the app's page.
		await page.evaluate((srcdoc) => {
			const frame = document.createElement("iframe");
			frame.setAttribute("sandbox", "allow-scripts");
			frame.srcdoc = srcdoc;
			document.body.append(frame);
		}, demoSandboxPage(`<link rel=stylesheet href="https://unpkg.com/y.css"><p id=p>x</p><img src="${data}"><img src="https://other.example/demo.png"><script>onload=()=>{p.id="done"}</script>`));
		const card = await (await page.$$("iframe")).at(-1)!.contentFrame();
		const inner = await (await card.waitForSelector("iframe"))!.contentFrame();
		await inner.waitForSelector("#done", { timeout: 5_000 });
		assert.deepEqual(await inner.evaluate(() => [getComputedStyle(document.querySelector("p")!).color, ...[...document.images].map((image) => image.naturalWidth)]), ["rgb(255, 0, 0)", 1, 0]);
		assert.deepEqual(requested.slice(2), ["https://unpkg.com/y.css"]);
		await page.close();
	});
});
