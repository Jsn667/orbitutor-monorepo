/**
 * Loaded before every desktop test file (`--import` in the test script): the
 * desktop's boot, so the shared packages behave as they do in the app.
 */
import { bootDesktop } from "../../src/server/boot.ts";

bootDesktop();
