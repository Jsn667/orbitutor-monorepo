/**
 * The build-time gate of the test-only switches (server/test-mode.ts; user
 * decision 2026-12-07: e2e runs production builds). A normal `next build`
 * inlines ORBITUTOR_E2E_BUILD="" (next.config.ts), so mock sign-in is
 * impossible in it whatever the runtime environment says; a `build:e2e`
 * build inlines "1", and then the switches still need ORBITUTOR_E2E=1.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, describe, it } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-test-mode-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.ORBITUTOR_BLOB_DIR = path.join(scratch, "blobs");

const { default: nextConfig, e2eBuildFlag } = await import("../next.config.ts");
const { pageCsp } = await import("@orbitutor/server/server/page-csp.ts");
const { testBuildAllowed, testModeAllowed } = await import("../server/test-mode.ts");
const { enabledProviders, testProvidersAllowed } = await import("../server/auth-providers.ts");
const { e2eAllowedModelOrigin } = await import("../server/model-fetch.ts");
const { e2eModelCatalogOrigin } = await import("../server/model-catalog-origin.ts");
const { installHostedHooks } = await import("../server/hooks.ts");
const { modelCatalogOrigin, PI_DEV_ORIGIN } = await import("@orbitutor/server/server/model-catalog-origin.ts");
const { createBlobStoreFromEnv } = await import("../server/blobs.ts");
const { fsUploadRouteEnabled } = await import("../server/uploads-fs.ts");

/** Run `fn` as a server of one build: NODE_ENV, the (here runtime) build flag
 * and ORBITUTOR_E2E, with no S3 endpoint. */
const SAVED = ["NODE_ENV", "ORBITUTOR_E2E", "ORBITUTOR_E2E_BUILD", "R2_ENDPOINT", "ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN"].map((k) => [k, process.env[k]] as const);
afterEach(() => { for (const [k, v] of SAVED) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
function asServer(env: { NODE_ENV: string; ORBITUTOR_E2E?: string; build: boolean }) {
	const target = process.env as Record<string, string | undefined>;
	target.NODE_ENV = env.NODE_ENV;
	if (env.ORBITUTOR_E2E === undefined) delete target.ORBITUTOR_E2E; else target.ORBITUTOR_E2E = env.ORBITUTOR_E2E;
	if (env.build) target.ORBITUTOR_E2E_BUILD = "1"; else delete target.ORBITUTOR_E2E_BUILD;
	delete target.R2_ENDPOINT;
}

const WEB = path.resolve(import.meta.dirname, "..");
const PROD = { NODE_ENV: "production" } as const;
const MOCK = { AUTH_PROVIDERS: "mock-oidc", MOCK_OIDC_ISSUER: "http://127.0.0.1:1/issuer", MOCK_OIDC_CLIENT_ID: "id", MOCK_OIDC_CLIENT_SECRET: "secret" };

describe("next.config.ts", () => {
	it("gives each path the page network policy", async () => {
		assert.deepEqual(await nextConfig.headers?.(), [{ source: "/:path*", headers: [{ key: "Content-Security-Policy", value: pageCsp() }] }]);
	});
});

describe("next.config.ts bakes the e2e flag in at build time", () => {
	it("a normal build: \"\" (ORBITUTOR_E2E_BUILD unset or anything but 1)", () => {
		for (const value of [undefined, "", "0", "true", "yes"]) assert.equal(e2eBuildFlag({ ORBITUTOR_E2E_BUILD: value }), "", String(value));
	});

	it("build:e2e: \"1\"", () => {
		assert.equal(e2eBuildFlag({ ORBITUTOR_E2E_BUILD: "1" }), "1");
		const pkg = JSON.parse(fs.readFileSync(path.join(WEB, "package.json"), "utf8")) as { scripts: Record<string, string> };
		assert.match(pkg.scripts["build:e2e"]!, /ORBITUTOR_E2E_BUILD=1 ORBITUTOR_WEB_DIST_DIR=\.next-e2e next build/);
		assert.doesNotMatch(pkg.scripts.build!, /ORBITUTOR_E2E_BUILD/);
	});

	it("the gate reads the literal Next inlines", () => {
		const source = fs.readFileSync(path.join(WEB, "server/test-mode.ts"), "utf8");
		assert.match(source, /return process\.env\.ORBITUTOR_E2E_BUILD === "1";/);
	});
});

describe("a normal production build: mock sign-in is impossible", () => {
	it("refuses every test-only switch, also with ORBITUTOR_E2E=1", () => {
		assert.equal(testBuildAllowed(PROD, false), false);
		assert.equal(testModeAllowed({ ...PROD, ORBITUTOR_E2E: "1" }, false), false);
		assert.equal(testProvidersAllowed({ ...PROD, ORBITUTOR_E2E: "1" }, false), false);
		assert.throws(() => enabledProviders({ ...PROD, ORBITUTOR_E2E: "1", ...MOCK }), /test-only/);
		assert.equal(e2eAllowedModelOrigin({ ...PROD, ORBITUTOR_E2E: "1", ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN: "http://127.0.0.1:2" }), undefined);
		assert.equal(e2eModelCatalogOrigin({ ...PROD, ORBITUTOR_E2E: "1", ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN: "http://127.0.0.1:3" }), undefined);
	});

	it("the model catalog refresh keeps pi.dev, also with ORBITUTOR_E2E=1 and a catalog origin", () => {
		asServer({ NODE_ENV: "production", ORBITUTOR_E2E: "1", build: false });
		process.env.ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN = "http://127.0.0.1:3";
		installHostedHooks();
		assert.equal(modelCatalogOrigin(), PI_DEV_ORIGIN);
	});

	it("the filesystem blob driver and its upload route are refused, also with ORBITUTOR_E2E=1", () => {
		asServer({ NODE_ENV: "production", ORBITUTOR_E2E: "1", build: false });
		assert.throws(() => createBlobStoreFromEnv(), /not allowed in production/);
		assert.equal(fsUploadRouteEnabled(), false);
		assert.equal(e2eAllowedModelOrigin({ ...process.env, ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN: "http://127.0.0.1:2" }), undefined);
		assert.throws(() => enabledProviders({ ...process.env, ...MOCK }), /test-only/);
	});
});

describe("a build:e2e build: allowed only with ORBITUTOR_E2E=1", () => {
	it("with ORBITUTOR_E2E=1: allowed", () => {
		assert.equal(testBuildAllowed({ ...PROD, ORBITUTOR_E2E: "1" }, true), true);
		assert.equal(testBuildAllowed(PROD, true), false);
		assert.equal(testModeAllowed({ ...PROD, ORBITUTOR_E2E: "1" }, true), true);
		assert.equal(testProvidersAllowed({ ...PROD, ORBITUTOR_E2E: "1" }, true), true);
	});

	it("the filesystem blob driver, its upload route, the model origin and mock-oidc run with ORBITUTOR_E2E=1", () => {
		asServer({ NODE_ENV: "production", ORBITUTOR_E2E: "1", build: true });
		assert.equal(createBlobStoreFromEnv().kind, "fs");
		assert.equal(fsUploadRouteEnabled(), true);
		assert.equal(e2eAllowedModelOrigin({ ...process.env, ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN: "http://127.0.0.1:2/v1" }), "http://127.0.0.1:2");
		assert.equal(e2eModelCatalogOrigin({ ...process.env, ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN: "http://127.0.0.1:3/x" }), "http://127.0.0.1:3");
		assert.equal(e2eModelCatalogOrigin({ ...process.env, ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN: "file:///etc" }), undefined);
		assert.equal(e2eModelCatalogOrigin({ ...process.env, ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN: "not a url" }), undefined);
		process.env.ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN = "http://127.0.0.1:3";
		installHostedHooks();
		assert.equal(modelCatalogOrigin(), "http://127.0.0.1:3");
		delete process.env.ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN;
		installHostedHooks();
		assert.equal(modelCatalogOrigin(), PI_DEV_ORIGIN);
		assert.equal(enabledProviders({ ...process.env, ...MOCK }).map((p) => p.id).join(), "mock-oidc");
	});

	it("each of them refused without ORBITUTOR_E2E=1", () => {
		asServer({ NODE_ENV: "production", build: true });
		assert.throws(() => createBlobStoreFromEnv(), /not allowed in production/);
		assert.equal(fsUploadRouteEnabled(), false);
		assert.equal(e2eAllowedModelOrigin({ ...process.env, ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN: "http://127.0.0.1:2" }), undefined);
		assert.equal(e2eModelCatalogOrigin({ ...process.env, ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN: "http://127.0.0.1:3" }), undefined);
		assert.throws(() => enabledProviders({ ...process.env, ...MOCK }), /test-only/);
	});

	it("without it: refused", () => {
		for (const flag of [undefined, "", "0", "true"]) {
			assert.equal(testModeAllowed({ ...PROD, ORBITUTOR_E2E: flag }, true), false, String(flag));
			assert.equal(testProvidersAllowed({ ...PROD, ORBITUTOR_E2E: flag }, true), false, String(flag));
		}
	});
});

describe("next dev and the unit tests (NODE_ENV other than production)", () => {
	it("as before: ORBITUTOR_E2E=1 turns the test-only switches on", () => {
		assert.equal(testModeAllowed({ NODE_ENV: "development", ORBITUTOR_E2E: "1" }, false), true);
		assert.equal(testModeAllowed({ NODE_ENV: "test" }, false), false);
		assert.equal(enabledProviders({ NODE_ENV: "test", ORBITUTOR_E2E: "1", ...MOCK }).map((p) => p.id).join(), "mock-oidc");
	});

	it("the filesystem blob driver still serves local development without ORBITUTOR_E2E (no S3 endpoint)", () => {
		asServer({ NODE_ENV: "development", build: false });
		assert.equal(createBlobStoreFromEnv().kind, "fs");
		assert.equal(fsUploadRouteEnabled(), true);
	});
});
