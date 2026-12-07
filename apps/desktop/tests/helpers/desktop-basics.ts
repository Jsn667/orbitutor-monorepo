/**
 * Loaded before every desktop test file (`--import` in the test script): the
 * desktop's registrations that load no store (app identity, API request
 * policy). The full boot (src/server/boot.ts) loads the stores, so a test that
 * needs it (a desktop-only provider) calls bootDesktop() after setting
 * LH_DATA_DIR.
 */
import { installDesktopBasics } from "../../src/server/basics.ts";

installDesktopBasics();
