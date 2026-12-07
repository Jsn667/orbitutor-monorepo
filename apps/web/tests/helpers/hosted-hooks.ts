/**
 * TEST-ONLY: install the hosted hooks of the server package
 * (src/server/hosted/hooks.ts) before any package module loads. Import it
 * FIRST in a test that runs package code with ORBITUTOR_HOSTED=1; the hooks
 * read the mode per call, so desktop cases in the same file are unchanged.
 */
import { installHostedHooks } from "../../src/server/hosted/hooks.ts";

installHostedHooks();
