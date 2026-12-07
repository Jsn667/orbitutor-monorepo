import path from "node:path";

/** The shared test fixtures (golden data, sample PDFs, the fake Claude Code
 * CLI, the test TLS pair), for tests outside this package:
 * `@orbitutor/server/testing/fixtures.ts`. */
export const FIXTURES_DIR = path.join(import.meta.dirname, "fixtures");
export const GOLDEN_DATA_DIR = path.join(FIXTURES_DIR, "golden-data");
