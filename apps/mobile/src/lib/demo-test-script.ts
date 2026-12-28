/**
 * The script that tests a demo in the hidden page (hidden-pages.ts, D-031). It
 * runs in the demo's frame, after the lock script and before the demo, and
 * reports the errors after the demo had time to run.
 *
 * WebKit hides the text of an error in a sandboxed frame ("Script error."), and
 * the assistant cannot repair that. So the script catches the errors of timers
 * and listeners itself, and runs a failed inline script one more time to read
 * its error. The demo failed already, so a second run does no harm.
 */
export const MAX_ERRORS = 20;
export const MAX_ERROR_CHARS = 500;
export const MAX_PROBE_CHARS = 2000;

/** JSON that cannot end a script. */
const literal = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

export const demoTestScript = (probe: string | undefined, settleMs: number) => `(function () {
	var w = window;
	var parent = w.parent;
	var wait = w.setTimeout.bind(w);
	var probe = ${literal(probe ?? null)};
	var lists = { consoleErrors: [], pageErrors: [], failedRequests: [] };
	function text(value) {
		try {
			if (value && value.message) return String(value.message);
			return typeof value === "object" ? JSON.stringify(value) : String(value);
		} catch (e) {
			return "unknown error";
		}
	}
	function add(name, value) {
		var line = text(value).slice(0, ${MAX_ERROR_CHARS});
		if (lists[name].length < ${MAX_ERRORS} && lists[name].indexOf(line) < 0) lists[name].push(line);
	}
	var caught = false;
	function guard(run) {
		return function () {
			try {
				return run.apply(this, arguments);
			} catch (e) {
				caught = true;
				add("pageErrors", e);
				throw e;
			}
		};
	}
	["setTimeout", "setInterval", "requestAnimationFrame"].forEach(function (name) {
		var real = w[name];
		if (typeof real !== "function") return;
		w[name] = function (run) {
			var rest = Array.prototype.slice.call(arguments, 1);
			return real.apply(w, [typeof run === "function" ? guard(run) : run].concat(rest));
		};
	});
	var guarded = new WeakMap();
	var target = w.EventTarget.prototype;
	var listen = target.addEventListener;
	var forget = target.removeEventListener;
	target.addEventListener = function (type, run, options) {
		if (typeof run !== "function") return listen.call(this || w, type, run, options);
		if (!guarded.has(run)) guarded.set(run, guard(run));
		return listen.call(this || w, type, guarded.get(run), options);
	};
	target.removeEventListener = function (type, run, options) {
		return forget.call(this || w, type, (typeof run === "function" && guarded.get(run)) || run, options);
	};
	function hiddenError() {
		if (caught) return void (caught = false);
		var script = document.currentScript;
		var code = script && !script.src ? script.textContent : "";
		try {
			if (code) (0, eval)("(function () {" + code + "\\n})").call(w);
		} catch (e) {
			return add("pageErrors", e);
		}
		add("pageErrors", "A script failed" + (code ? ": " + code.trim().slice(0, 100) : "."));
	}
	console.error = function () {
		add("consoleErrors", Array.prototype.map.call(arguments, text).join(" "));
	};
	listen.call(w, "error", function (event) {
		if (event.message) {
			if (/^Script error\\.?$/.test(event.message)) return hiddenError();
			caught = false;
			return add("pageErrors", event.message);
		}
		var url = event.target && (event.target.src || event.target.href);
		if (url) add("failedRequests", url);
	}, true);
	listen.call(w, "unhandledrejection", function (event) {
		add("pageErrors", event.reason);
	});
	listen.call(document, "securitypolicyviolation", function (event) {
		add("failedRequests", (event.blockedURI || "inline") + " (the phone blocks this: " + event.effectiveDirective + ")");
	});
	function report() {
		var answer = { type: "lh-demo-test" };
		for (var name in lists) answer[name] = lists[name];
		if (probe !== null)
			try {
				answer.probeResult = text((0, eval)(probe)).slice(0, ${MAX_PROBE_CHARS});
			} catch (e) {
				answer.probeResult = "The probe failed: " + text(e).slice(0, ${MAX_ERROR_CHARS});
			}
		parent.postMessage(answer, "*");
	}
	listen.call(w, "load", function () { wait(report, ${settleMs}); });
})();
`;
