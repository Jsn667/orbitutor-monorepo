/**
 * Loaded before every test file of this package (`--import` in the test
 * script): the app identity an app configures at boot (configureAppInfo). A
 * test identity, not a product version; it satisfies the fixtures' plugin
 * minAppVersion checks. Tests that need an app's own values configure them.
 */
import { configureAppInfo } from "../../src/app-info.ts";

configureAppInfo({ version: "1.0.0", homepage: "https://example.invalid/orbitutor" });
