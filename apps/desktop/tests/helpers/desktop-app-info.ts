/**
 * Loaded before every desktop test file (`--import` in the test script): the
 * desktop's app identity (configureAppInfo). Only that: the full boot
 * (src/server/boot.ts) loads the stores, so a test that needs it (a
 * desktop-only provider) calls bootDesktop() after setting LH_DATA_DIR.
 */
import { configureDesktopAppInfo } from "../../src/server/app-info.ts";

configureDesktopAppInfo();
