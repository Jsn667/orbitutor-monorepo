// StrykerJS config. Only `mutate-changed` can start a mutation run: it tests
// the changed lines, not full files. It makes a token for one start.
// This guard does not affect normal tests or CI.
import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";

function startedByMutateChanged() {
	const token = process.env.MUTATE_CHANGED_TOKEN ?? "";
	if (!/^[0-9a-f]{32}$/.test(token)) return false;
	const file = join(homedir(), "Library/Caches/mutate-changed/tokens", token);
	try {
		const folder = readFileSync(file, "utf8");
		rmSync(file);
		return folder === process.cwd();
	} catch {
		return false;
	}
}

if (!startedByMutateChanged()) {
	throw new Error(
		"Do not start StrykerJS directly. Run `mutate-changed`: it tests only the changed lines. " +
			"If you do not have this command, skip the mutation check. It is information, not a gate.",
	);
}

export default {
	testRunner: "command", // The command is in mutate-changed.json.
	mutate: ["packages/{core,server,ui}/src/**/*.{ts,tsx}"],
	coverageAnalysis: "off",
	timeoutMS: 60000,
};
