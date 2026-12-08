/**
 * Loaded before every test file of this app (`--import` in the test script):
 * the web app's identity (configureAppInfo, its package.json) and test
 * folders (configureAppPaths) in a fresh temp dir, so a test that leaves
 * LH_DATA_DIR / LH_AUTH_FILE unset never touches a real folder. Installs
 * nothing else: a test that runs package code imports ./hosted-hooks.ts
 * first, which installs every hook of the web app.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configureAppInfo } from "@orbitutor/server/app-info.ts";
import { configureAppPaths } from "@orbitutor/server/app-paths.ts";
import { WEB_APP_INFO } from "../../server/app.ts";

configureAppInfo(WEB_APP_INFO);

const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orbitutor-web-test-app-"));
const TEST_APP_PATHS = { appRoot, dataDir: path.join(appRoot, "data"), authFile: path.join(appRoot, "auth.json") };
configureAppPaths(TEST_APP_PATHS);
