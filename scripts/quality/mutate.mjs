#!/usr/bin/env node
// Starts `mutate-changed`, the only command for mutation tests. It tests the
// changed lines, in a safe copy. The command is on the owner's Mac, not in this
// repository. Usage: npm run quality:mutate

import { spawnSync } from "node:child_process";

const { error, status } = spawnSync("mutate-changed", process.argv.slice(2), { stdio: "inherit" });
if (error) {
	console.error(
		error.code === "ENOENT"
			? "The command `mutate-changed` is not installed on this computer. Skip the mutation check, and say so in the PR. Do not start StrykerJS directly."
			: `mutate-changed did not start: ${error.message}`,
	);
}
process.exitCode = status ?? 1;
