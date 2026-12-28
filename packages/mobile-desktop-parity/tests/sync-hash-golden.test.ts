/// <reference types="node" />
/**
 * The phone and the desktop must calculate the same sync hashes and the same
 * ids for the same data (ADR 0005). If not, each sync sends each lesson. The
 * phone side is the engine bundle that the app ships.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

import { sync } from "lh-solo-engine";

import { goldenHashes } from "./helpers/golden-hashes";

const SERVER = path.resolve(__dirname, "../../server");

it("the phone and the desktop calculate the same hashes for the golden data", () => {
	const script = path.join(__dirname, "helpers/fork-sync-hashes.mts");
	const stdout = execFileSync(path.join(SERVER, "../../node_modules/.bin/tsx"), [script, SERVER], {
		cwd: SERVER,
		encoding: "utf8",
	});
	const desktop = JSON.parse(stdout) as Record<string, string>;
	expect(Object.keys(desktop).length).toBeGreaterThan(8);
	expect(goldenHashes(sync, SERVER)).toEqual(desktop);
}, 60_000);
