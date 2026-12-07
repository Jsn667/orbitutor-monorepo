/**
 * TEST-ONLY: install every hook of the web app (server/hooks.ts) before any
 * package module loads. Import it FIRST in a test that runs package code
 * (after setting LH_DATA_DIR and friends). The app's identity and test
 * folders come from app-basics.ts (`--import` in the test script).
 */
import { installHostedHooks } from "../../server/hooks.ts";

installHostedHooks();
