/**
 * PUT /api/settings/onboarding and GET /api/settings (slice L7), end to end on
 * a temporary data folder: the wizard's "done" or "skipped" for each page
 * lands in the settings record, the other sections stay, and a bad body is a
 * 400 that writes nothing.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// Isolate all disk and auth state BEFORE any application import.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-onboarding-route-"));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const settingsFile = path.join(process.env.LH_DATA_DIR, "settings.json");
const initial = { version: 1, general: { autoUpdate: false }, futureSection: { preserved: true } };
fs.writeFileSync(settingsFile, JSON.stringify(initial));
const { PUT } = await import("#server/routes/settings/[section].ts");
const { GET } = await import("#server/routes/settings.ts");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const put = (body: unknown) => PUT(new Request("http://localhost/api/settings/onboarding", {
	method: "PUT", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body),
}), { params: Promise.resolve({ section: "onboarding" }) });
const onDisk = () => JSON.parse(fs.readFileSync(settingsFile, "utf-8")) as Record<string, unknown>;
const read = async () => ((await (await GET()).json()) as { settings: Record<string, unknown> }).settings;

test("a PUT stores the statuses, keeps the other sections, and GET returns them", async () => {
	const res = await put({ pages: { welcome: "done", access: "skipped" } });
	assert.equal(res.status, 200);
	assert.deepEqual(((await res.json()) as { settings: { onboarding: unknown } }).settings.onboarding, { pages: { welcome: "done", access: "skipped" } });
	assert.deepEqual(onDisk(), { ...initial, onboarding: { pages: { welcome: "done", access: "skipped" } } });
	assert.deepEqual((await read()).onboarding, { pages: { welcome: "done", access: "skipped" } });
});

test("a PUT replaces the whole section", async () => {
	assert.equal((await put({ pages: { welcome: "done", access: "done", models: "skipped" } })).status, 200);
	assert.equal((await put({ pages: { lesson: "done" } })).status, 200);
	assert.deepEqual(onDisk().onboarding, { pages: { lesson: "done" } });
});

test("a bad body is a 400 and the record does not change", async () => {
	assert.equal((await put({ pages: { welcome: "done" } })).status, 200);
	const before = fs.readFileSync(settingsFile, "utf-8");
	for (const bad of [{ pages: { welcome: "seen" } }, { pages: { tour: "done" } }, { pages: [] }, [], "not json"]) {
		const res = await put(bad);
		assert.equal(res.status, 400, `400 for ${JSON.stringify(bad)}`);
		assert.equal(typeof ((await res.json()) as { error?: unknown }).error, "string");
		assert.equal(fs.readFileSync(settingsFile, "utf-8"), before);
	}
});

test("GET drops a broken status that is on disk", async () => {
	fs.writeFileSync(settingsFile, JSON.stringify({ ...initial, onboarding: { pages: { welcome: "done", access: "maybe", tour: "done" } } }));
	assert.deepEqual((await read()).onboarding, { pages: { welcome: "done" } });
});

test("a section name from the object prototype is a 404 and writes nothing", async () => {
	const before = fs.readFileSync(settingsFile, "utf-8");
	for (const section of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
		const res = await PUT(new Request(`http://localhost/api/settings/${section}`, {
			method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: 1 }),
		}), { params: Promise.resolve({ section }) });
		assert.equal(res.status, 404, `404 for ${section}`);
		assert.equal(fs.readFileSync(settingsFile, "utf-8"), before);
	}
});
