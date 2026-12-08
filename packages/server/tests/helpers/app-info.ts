/**
 * Loaded before every test file of this package (`--import` in the test
 * script): what an app configures at boot. A test identity (configureAppInfo),
 * not a product version; it satisfies the fixtures' plugin minAppVersion
 * checks. Test folders (configureAppPaths) in a fresh temp dir, so a test
 * that leaves LH_DATA_DIR / LH_AUTH_FILE unset never touches an app's real
 * folders. Tests that need an app's own values configure them.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configureAppInfo } from "../../src/app-info.ts";
import { configureAppPaths } from "../../src/app-paths.ts";

configureAppInfo({ version: "1.0.0", homepage: "https://example.invalid/orbitutor" });

const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orbitutor-server-test-app-"));
configureAppPaths({ appRoot, dataDir: path.join(appRoot, "data"), authFile: path.join(appRoot, "auth.json") });
