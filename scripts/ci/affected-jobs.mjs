// Which CI jobs a pull request needs, from the tasks Nx finds affected.
//
//   node scripts/ci/affected-jobs.mjs <base sha> <head sha>
//
// Nx matches the changed files against each task's inputs (nx.json and the
// project.json files), so a job runs only when one of its tasks can see the
// change. Writes one `<job>=true|false` line per job to $GITHUB_OUTPUT (or
// stdout). Without a base (pushes, manual runs) every job runs.
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const JOBS = {
	core: ["@orbitutor/core:typecheck"],
	desktop: ["orbitutor:typecheck", "orbitutor:lint", "orbitutor:rebrand:check", "orbitutor:test"],
	"desktop-phone-integration": ["orbitutor:test:phone-integration"],
	"desktop-standalone": ["orbitutor:build", "orbitutor:test-native"],
	mobile: [
		"orbitutor-mobile:format:check",
		"orbitutor-mobile:lint",
		"orbitutor-mobile:typecheck",
		"orbitutor-mobile:test",
	],
	parity: [
		"@orbitutor/mobile-desktop-parity:format:check",
		"@orbitutor/mobile-desktop-parity:lint",
		"@orbitutor/mobile-desktop-parity:typecheck",
		"@orbitutor/mobile-desktop-parity:test",
		"@orbitutor/mobile-desktop-parity:test:integration",
	],
	website: [
		"@orbitutor/website:format:check",
		"@orbitutor/website:typecheck",
		"@orbitutor/website:build",
		"@orbitutor/website:test",
		"@orbitutor/website:deploy:dry-run",
	],
};

const [base, head] = process.argv.slice(2);
let affected = null;
if (base) {
	const targets = [
		...new Set(
			Object.values(JOBS)
				.flat()
				.map((t) => t.split(":").slice(1).join(":")),
		),
	];
	const out = execFileSync(
		"node_modules/.bin/nx",
		["affected", "-t", targets.join(","), `--base=${base}`, `--head=${head}`, "--explain=stdout"],
		{ encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NX_DAEMON: "false" } },
	);
	const explanation = JSON.parse(out.slice(out.indexOf("{")));
	affected = new Set(Object.keys(explanation.affected));
	console.error(`Affected tasks:\n  ${[...affected].sort().join("\n  ") || "(none)"}`);
}

const lines = Object.entries(JOBS).map(
	([job, tasks]) => `${job}=${affected ? tasks.some((t) => affected.has(t)) : true}`,
);
if (process.env.GITHUB_OUTPUT)
	fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
