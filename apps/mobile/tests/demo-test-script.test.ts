/** The script that tests a demo in the hidden page (D-031), in a real DOM. */
import { JSDOM, VirtualConsole } from "jsdom";

import { demoTestScript } from "@/lib/demo-test-script";

type Report = {
	consoleErrors: string[];
	pageErrors: string[];
	failedRequests: string[];
	probeResult?: string;
};

/** Runs a demo and gives its report. `hide`: errors with no text, as WebKit gives them in the frame. */
function run(demo: string, { probe, hide = false }: { probe?: string; hide?: boolean } = {}) {
	return new Promise<Report>((done) => {
		const hider = `addEventListener("error", function (e) {
			if (!e.message || e.message === "Script error.") return;
			e.stopImmediatePropagation();
			dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
		}, true);`;
		const page =
			`<!doctype html><script>${hide ? hider : ""}${demoTestScript(probe, 60)}</script>` + demo;
		new JSDOM(page, {
			runScripts: "dangerously",
			pretendToBeVisual: true,
			virtualConsole: new VirtualConsole(),
			beforeParse(window) {
				window.addEventListener("message", (event) => {
					if (event.data.type !== "lh-demo-test") return;
					const { type: _type, ...report } = JSON.parse(JSON.stringify(event.data));
					window.close();
					done(report as Report);
				});
			},
		});
	});
}
const CLEAN = { consoleErrors: [], pageErrors: [], failedRequests: [] };

it("gives a clean report, with the result of the probe", async () => {
	const demo = "<script>let n = 0; setTimeout(function () { n = 7; }, 5);</script>";
	expect(await run(demo, { probe: "n" })).toEqual({ ...CLEAN, probeResult: "7" });
	expect(await run(demo)).toEqual(CLEAN);
});

it("says that the probe failed, and the demo still passes", async () => {
	const report = await run("<p>x</p>", { probe: "1 +" });
	expect(report).toMatchObject(CLEAN);
	expect(report.probeResult).toMatch(/^The probe failed: /);
});

it("reports the console, a rejection and a missing file", async () => {
	const report = await run(
		`<script>
			console.error("bad", { a: 1 });
			dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new Error("late") }));
			var s = document.createElement("script"); s.src = "https://cdn.example/x.js";
			document.head.append(s); s.dispatchEvent(new Event("error"));
		</script>`,
	);
	expect(report).toEqual({
		consoleErrors: ['bad {"a":1}'],
		pageErrors: ["late"],
		failedRequests: ["https://cdn.example/x.js"],
	});
});

it.each([
	["a script", "<script>const a = 1; missing();</script>"],
	["a timer", "<script>setTimeout(function () { missing(); }, 1);</script>"],
	["a frame", "<script>requestAnimationFrame(function () { missing(); });</script>"],
	["a listener", '<script>addEventListener("load", function () { missing(); });</script>'],
])("finds the text of a hidden error in %s", async (_where, demo) => {
	const { pageErrors } = await run(demo, { hide: true });
	expect(pageErrors).toEqual(["missing is not defined"]);
});

it("names the script when its error does not come again", async () => {
	const demo = "<script>if (!window.x) { window.x = 1; missing(); }</script>";
	const { pageErrors } = await run(demo, { hide: true });
	expect(pageErrors[0]).toMatch(/^A script failed: if \(!window\.x\)/);
});

it("keeps removeEventListener working", async () => {
	const demo = `<script>
		var hits = 0; function hit() { hits++; }
		addEventListener("x", hit); dispatchEvent(new Event("x"));
		removeEventListener("x", hit); dispatchEvent(new Event("x"));
	</script>`;
	expect(await run(demo, { probe: "hits" })).toEqual({ ...CLEAN, probeResult: "1" });
});
