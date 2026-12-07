/// <reference types="node" />
/**
 * src/shims/node-crypto.ts (in apps/mobile) must give byte-identical results
 * to Node's crypto for what the shared code uses. The strongest check: the
 * fork's real coverage fingerprint (src/core/coverage.ts), run once with the
 * shim and by the fork with Node, over the golden fixture chats.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import * as shim from "@/shims/node-crypto";

// The desktop's Node code (stores, server, fixtures) lives in @orbitutor/server.
const FORK = path.resolve(__dirname, "../../server");

const shimHex = (...parts: (string | Uint8Array)[]) => {
	const h = shim.createHash("sha256");
	for (const p of parts) h.update(p);
	return h.digest("hex");
};

describe("the fork's coverage fingerprint", () => {
	// Jest cannot load the fork's ESM-only dependencies (typebox), so a tsx
	// script in the fork computes the real fingerprints with Node and the
	// exact strings they hash. The shim must give the same digest.
	it("is identical with the shim for every golden message", () => {
		const script = path.join(__dirname, "helpers/fork-fingerprints.mts");
		const stdout = execFileSync(path.join(FORK, "../../node_modules/.bin/tsx"), [script, FORK], {
			cwd: FORK,
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
		});
		const pairs = JSON.parse(stdout) as { input: string; digest: string }[];
		expect(pairs.length).toBeGreaterThan(10);
		for (const { input, digest } of pairs) expect(shimHex(input)).toBe(digest);
	}, 60_000);
});
