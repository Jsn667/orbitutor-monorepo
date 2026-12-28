/**
 * Run with tsx from the server folder (see tests/sync-hash-golden.test.ts).
 * Prints the hashes that the desktop's own code gives for the golden data.
 */
import path from "node:path";

const server = process.argv[2]!;
const { goldenHashes } = await import(path.join(import.meta.dirname, "golden-hashes.ts"));
const sync = await import(path.join(server, "../core/src/sync/index.ts"));
process.stdout.write(JSON.stringify(goldenHashes(sync, server)));
