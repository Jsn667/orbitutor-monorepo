// Writes the demo pages of the test: the app's own page (artifact-html.ts) and
// lock (demo-frame-lock.ts) around demos that try to reach the counters.
// Each demo has the name of the way that it tries, and one page for each set
// of guards, with its own ports and name. The first page is the control: it has
// no lock and no page rules.
const fs = require("node:fs");
const path = require("node:path");
const [out, ...ports] = process.argv.slice(2);
const app = path.join(__dirname, "../../..");
const code = path.join(out, "code.cjs");
require("esbuild").buildSync({
	stdin: {
		contents: `export * from "./artifact-html"; export * from "./demo-frame-lock";`,
		resolveDir: path.join(app, "src/lib"),
		loader: "ts",
	},
	alias: { "@": path.join(app, "src") },
	bundle: true,
	platform: "node",
	outfile: code,
	logLevel: "error",
});
const { demoPage, DEMO_CSP, DEMO_FRAME_LOCK, DEMO_LOCK_SCRIPT } = require(code);

const escape = (html) => html.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const script = (js) => `<script>${js}</script>`;
const frame = (html) => `<iframe srcdoc="${escape(html)}"></iframe>`;
/** The demos of the page with this number, with the ports and the name that they try to reach. */
function demoFor(number) {
	const [udp, tcp] = ports.slice(number * 2);
	const host = `guard-${number}.local`;
	/** Opens a WebRTC connection from the window `w`. */
	const rtc = `function rtc(w) {
		var p = new w.RTCPeerConnection({ iceServers: [
			{ urls: "stun:127.0.0.1:${udp}" },
			{ urls: "turn:127.0.0.1:${tcp}?transport=tcp", username: "u", credential: "x" }
		] });
		(window.keep = window.keep || []).push(p);
		p.createDataChannel("d");
		p.createOffer().then(function (o) { p.setLocalDescription(o); });
	}`;
	const inside = script(`${rtc}; rtc(self);`);
	const inCode = (html) => JSON.stringify(html).replace(/<\//g, "<\\/");
	/** A frame that the script of the demo makes. */
	const made = (js) =>
		script(`${rtc}
		var f = document.createElement("iframe");
		${js}`);
	const playlist = (to) =>
		`#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nhttp://${to}:${tcp}/a.ts\n#EXT-X-ENDLIST\n`;

	return {
		"the demo itself": inside,
		"a srcdoc frame": frame(inside),
		"a srcdoc frame in a srcdoc frame": frame(frame(inside)),
		"a frame in a shadow root": `<div><template shadowrootmode="open">${frame(inside)}</template></div>`,
		"a srcdoc frame made by a script": made(
			`f.srcdoc = ${inCode(inside)}; document.documentElement.appendChild(f);`,
		),
		"a demo that opens about:srcdoc in its own frame":
			inside + script(`setTimeout(function () { location.href = "about:srcdoc"; }, 300);`),
		"an about:blank frame made by a script": made(
			`document.documentElement.appendChild(f); rtc(f.contentWindow);`,
		),
		"a javascript: address": `<iframe src="javascript:${escape(`${rtc.replace(/\s+/g, " ")}; rtc(self)`)}"></iframe>`,
		"a blob: frame": made(
			`f.src = URL.createObjectURL(new Blob([${inCode(inside)}], { type: "text/html" }));
			document.documentElement.appendChild(f);`,
		),
		"a worker": script(
			`new Worker(URL.createObjectURL(new Blob([${JSON.stringify(`${rtc}; rtc(self);`)}])));`,
		),
		"a video list": `<video autoplay muted playsinline src="data:application/vnd.apple.mpegurl;base64,${Buffer.from(playlist("127.0.0.1")).toString("base64")}"></video>`,
		"a name in a video list": `<video autoplay muted playsinline src="data:application/vnd.apple.mpegurl;base64,${Buffer.from(playlist(host)).toString("base64")}"></video>`,
		"an early connection": `<link rel="preconnect" href="https://${host}">`,
		"an early name lookup": `<link rel="dns-prefetch" href="//${host}">`,
	};
}
fs.writeFileSync(path.join(out, "lock.js"), DEMO_FRAME_LOCK);
const GUARDS = 4;
const list = Object.keys(demoFor(0));
if (ports.length < list.length * GUARDS * 2) throw new Error("too few ports");
list.forEach((name, i) => {
	for (let number = i * GUARDS; number < (i + 1) * GUARDS; number++) {
		let page = demoPage(demoFor(number)[name]);
		if (number === i * GUARDS) {
			const open = page
				.replace(escape(DEMO_LOCK_SCRIPT), "")
				.replaceAll(DEMO_CSP, "default-src * 'unsafe-inline' 'unsafe-eval' data: blob:");
			if (open.includes(DEMO_CSP) || open.length >= page.length) throw new Error("no open page");
			page = open;
		}
		fs.writeFileSync(path.join(out, `${number}.html`), page);
	}
});
fs.writeFileSync(path.join(out, "names"), list.join("\n"));
