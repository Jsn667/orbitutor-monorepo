#!/usr/bin/env node
// Bundle budget: the gzip size of the client JavaScript that a Next.js
// build sends to browsers (every .js file under <build>/static). The budget
// for each app is in bundle-budget.json. The check fails when an app grows
// above its budget. `--update` lowers a budget to the current size (rounded
// up to the next 10 KB) and never raises one. To raise a budget, edit the
// file by hand and give the reason in the PR.
//
// Usage: node scripts/quality/bundle.mjs <app> <build dir> [--update]
// Example: node scripts/quality/bundle.mjs apps/web apps/web/.next-e2e

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BUDGET = join(ROOT, "scripts/quality/bundle-budget.json");
const STEP = 10 * 1024;

/** The gzip size in bytes of every .js file under `dir`. */
export function clientBytes(dir) {
	let total = 0;
	const walk = (d) => {
		for (const name of readdirSync(d)) {
			const p = join(d, name);
			if (statSync(p).isDirectory()) walk(p);
			else if (name.endsWith(".js")) total += gzipSync(readFileSync(p), { level: 9 }).length;
		}
	};
	walk(dir);
	return total;
}

/** The new budget: the current size rounded up to STEP, never above the old budget. */
export function lowered(bytes, budget) {
	const rounded = Math.ceil(bytes / STEP) * STEP;
	return budget === undefined ? rounded : Math.min(budget, rounded);
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

function main() {
	const [app, build] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
	const update = process.argv.includes("--update");
	if (!app || !build) {
		console.error("usage: node scripts/quality/bundle.mjs <app> <build dir> [--update]");
		process.exit(2);
	}
	const staticDir = join(resolve(ROOT, build), "static");
	try {
		statSync(staticDir);
	} catch {
		console.error(`bundle: ${relative(ROOT, staticDir)} does not exist. Build the app first.`);
		process.exit(1);
	}
	const bytes = clientBytes(staticDir);
	let budgets = {};
	try {
		budgets = JSON.parse(readFileSync(BUDGET, "utf8"));
	} catch {}
	const budget = budgets[app];
	if (update) {
		budgets[app] = lowered(bytes, budget);
		writeFileSync(BUDGET, `${JSON.stringify(budgets, null, "\t")}\n`);
		console.log(`bundle: ${app} is ${kb(bytes)} gzip; budget ${kb(budgets[app])}`);
		return;
	}
	if (budget === undefined) {
		console.error(
			`bundle: ${app} has no budget in ${relative(ROOT, BUDGET)}. Run with --update once.`,
		);
		process.exit(1);
	}
	console.log(`bundle: ${app} client JavaScript is ${kb(bytes)} gzip; budget ${kb(budget)}`);
	if (bytes > budget) {
		console.error(
			`bundle: ${app} is ${kb(bytes - budget)} over its budget. Make it smaller, or raise the budget by hand with a reason in the PR.`,
		);
		process.exit(1);
	}
	if (lowered(bytes, budget) < budget)
		console.log("bundle: the budget can go down. Run with --update and commit the budget file.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
